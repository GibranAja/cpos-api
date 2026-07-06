import { Prisma, type PrismaClient, type StockMovementType } from '@prisma/client';
import { newId } from '../../lib/id';

type Tx = Prisma.TransactionClient | PrismaClient;

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export interface MovementInput {
  outletId: string;
  ingredientId: string;
  type: StockMovementType;
  /** signed delta: +restock, -sale/waste, ± adjustment */
  qtyDelta: Prisma.Decimal.Value;
  refType?: string;
  refId?: string;
  userId?: string | null;
}

/**
 * Apply one stock change atomically: read current balance, compute the new
 * balance, update the ingredient, and append a stock_movement ledger row.
 * Returns the resulting balance. Balances may go negative (allow + warn).
 */
export async function applyMovement(tx: Tx, input: MovementInput): Promise<Prisma.Decimal> {
  const ingredient = await tx.ingredient.findUnique({
    where: { id: input.ingredientId },
    select: { currentStock: true, outletId: true },
  });
  if (!ingredient) throw new Error(`Ingredient not found: ${input.ingredientId}`);

  const balanceAfter = D(ingredient.currentStock).add(D(input.qtyDelta));

  await tx.ingredient.update({
    where: { id: input.ingredientId },
    data: { currentStock: balanceAfter },
  });

  await tx.stockMovement.create({
    data: {
      id: newId(),
      outletId: input.outletId,
      ingredientId: input.ingredientId,
      type: input.type,
      qtyDelta: D(input.qtyDelta),
      balanceAfter,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      userId: input.userId ?? null,
    },
  });

  return balanceAfter;
}

export interface SaleItemForStock {
  productId: string;
  modifierIds: string[];
  qty: number;
}

export interface StockWarning {
  ingredientId: string;
  name: string;
  required: string;
  balanceAfter: string;
}

/**
 * Deduct the effective recipe (base product_recipe + selected modifier_recipe
 * deltas) × item qty for every recipe-based item in the sale, writing a
 * stock_movement(type=sale) per ingredient. Insufficient stock is allowed:
 * the balance may go negative and a warning is returned (never blocks a sale).
 */
export async function deductForSale(
  tx: Tx,
  outletId: string,
  orderId: string,
  items: SaleItemForStock[],
  userId?: string | null,
): Promise<StockWarning[]> {
  // Accumulate required qty per ingredient across the whole order.
  const required = new Map<string, Prisma.Decimal>();

  for (const item of items) {
    const qty = D(item.qty);

    const baseRecipe = await tx.productRecipe.findMany({
      where: { productId: item.productId },
      select: { ingredientId: true, qtyPerUnit: true },
    });
    for (const r of baseRecipe) {
      const add = D(r.qtyPerUnit).mul(qty);
      required.set(r.ingredientId, (required.get(r.ingredientId) ?? D(0)).add(add));
    }

    if (item.modifierIds.length) {
      const modRecipes = await tx.modifierRecipe.findMany({
        where: { modifierId: { in: item.modifierIds } },
        select: { ingredientId: true, qtyDelta: true },
      });
      for (const r of modRecipes) {
        const add = D(r.qtyDelta).mul(qty);
        required.set(r.ingredientId, (required.get(r.ingredientId) ?? D(0)).add(add));
      }
    }
  }

  const warnings: StockWarning[] = [];

  for (const [ingredientId, totalReq] of required) {
    if (totalReq.isZero()) continue;
    const balanceAfter = await applyMovement(tx, {
      outletId,
      ingredientId,
      type: 'sale',
      qtyDelta: totalReq.negated(),
      refType: 'order',
      refId: orderId,
      userId,
    });
    if (balanceAfter.lessThan(0)) {
      const ing = await tx.ingredient.findUnique({ where: { id: ingredientId }, select: { name: true } });
      warnings.push({
        ingredientId,
        name: ing?.name ?? ingredientId,
        required: totalReq.toString(),
        balanceAfter: balanceAfter.toString(),
      });
    }
  }

  return warnings;
}

/** Reverse a sale's deductions (used on void): re-add each sale movement's qty. */
export async function reverseSale(tx: Tx, outletId: string, orderId: string, userId?: string | null): Promise<void> {
  const saleMovements = await tx.stockMovement.findMany({
    where: { refType: 'order', refId: orderId, type: 'sale' },
    select: { ingredientId: true, qtyDelta: true },
  });
  for (const m of saleMovements) {
    await applyMovement(tx, {
      outletId,
      ingredientId: m.ingredientId,
      type: 'adjustment',
      qtyDelta: D(m.qtyDelta).negated(), // undo the negative sale delta
      refType: 'order_void',
      refId: orderId,
      userId,
    });
  }
}
