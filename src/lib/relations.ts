import { prisma } from './prisma';
import { errors } from './errors';

/**
 * Referential guards for soft-delete.
 *
 * A soft-delete used to fire regardless of who still pointed at the row, which
 * left dangling references behind (a product keeping a categoryId, or a pivot
 * row keeping a modifierGroupId, that no longer resolve to anything). Deleting
 * something that is still in use is now refused with a 409 the dashboard turns
 * into "masih dipakai oleh N produk".
 *
 * Only *live* referrers count — a row already in the trash is not a reason to
 * keep its category or modifier group around.
 */

/** Entities the dashboard knows how to name in the refusal message. */
type Referrer = 'product' | 'ingredient' | 'purchase' | 'order';

function refuse(subject: string, entity: Referrer, count: number): never {
  throw errors.conflict(`${subject} is still in use`, { reason: 'in_use', entity, count });
}

/** Products (live) that still sit in these categories. */
export async function assertCategoriesUnused(outletId: string, categoryIds: string[]): Promise<void> {
  const count = await prisma.product.count({
    where: { outletId, deletedAt: null, categoryId: { in: categoryIds } },
  });
  if (count > 0) refuse('Category', 'product', count);
}

/** Live products still attached to these modifier groups via the pivot. */
export async function assertModifierGroupsUnused(outletId: string, groupIds: string[]): Promise<void> {
  const count = await prisma.productModifierGroup.count({
    where: {
      modifierGroupId: { in: groupIds },
      product: { outletId, deletedAt: null },
    },
  });
  if (count > 0) refuse('Modifier group', 'product', count);
}

/** Live ingredients still sourced from these suppliers. */
export async function assertSuppliersUnused(outletId: string, supplierIds: string[]): Promise<void> {
  const count = await prisma.ingredient.count({
    where: { outletId, deletedAt: null, supplierId: { in: supplierIds } },
  });
  if (count > 0) refuse('Supplier', 'ingredient', count);
}

/** Live ingredients still measured in these units. */
export async function assertUomsUnused(outletId: string, uomIds: string[]): Promise<void> {
  const count = await prisma.ingredient.count({
    where: { outletId, deletedAt: null, uomId: { in: uomIds } },
  });
  if (count > 0) refuse('Unit', 'ingredient', count);
}

/**
 * Products that have been sold cannot be destroyed permanently: OrderItem keeps
 * a name snapshot, so receipts would survive, but any report grouping by
 * productId would quietly lose the sale. Such a product stays in the trash.
 */
export async function assertProductNeverSold(productId: string): Promise<void> {
  const count = await prisma.orderItem.count({ where: { productId } });
  if (count > 0) refuse('Product', 'order', count);
}

/**
 * A user is referenced by shifts, orders, purchases and stock adjustments, all
 * of them required relations (Restrict). Destroying one who ever worked a till
 * would either fail at the FK or tear a hole in the audit trail, so refuse it
 * up front with a message instead of surfacing a database error.
 */
export async function assertUserHasNoHistory(userId: string): Promise<void> {
  const [orders, shifts, purchases, adjustments] = await Promise.all([
    prisma.order.count({ where: { userId } }),
    prisma.shift.count({ where: { userId } }),
    prisma.purchase.count({ where: { userId } }),
    prisma.stockAdjustment.count({ where: { userId } }),
  ]);
  const count = orders + shifts + purchases + adjustments;
  if (count > 0) refuse('User', 'order', count);
}

/** An outlet still owning any catalog/inventory/sales row cannot be destroyed. */
export async function assertOutletIsEmpty(outletId: string): Promise<void> {
  const [products, orders, ingredients, users] = await Promise.all([
    prisma.product.count({ where: { outletId } }),
    prisma.order.count({ where: { outletId } }),
    prisma.ingredient.count({ where: { outletId } }),
    prisma.user.count({ where: { outletId } }),
  ]);
  if (products + ingredients > 0) refuse('Outlet', 'product', products + ingredients);
  if (orders + users > 0) refuse('Outlet', 'order', orders + users);
}
