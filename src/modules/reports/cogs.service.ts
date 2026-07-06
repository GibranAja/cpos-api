import { Prisma, type PrismaClient } from '@prisma/client';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export interface OrderItemForCogs {
  productId: string | null;
  qty: number;
  modifiersSnapshot: unknown; // jsonb: [{ modifierId?, group, name, priceDelta }]
}

/**
 * Cost lookup tables for an outlet, built once and reused across many orders.
 * COGS per line = Σ ingredient [(base qtyPerUnit) + Σ selected modifier qtyDelta] × qty × costPerUnit.
 */
export interface CostBook {
  ingredientCost: Map<string, number>;
  productRecipe: Map<string, { ingredientId: string; qty: Prisma.Decimal }[]>;
  modifierRecipe: Map<string, { ingredientId: string; qty: Prisma.Decimal }[]>;
}

export async function loadCostBook(prisma: PrismaClient, outletId: string): Promise<CostBook> {
  const [ingredients, productRecipes, modifierRecipes] = await Promise.all([
    prisma.ingredient.findMany({ where: { outletId }, select: { id: true, costPerUnit: true } }),
    prisma.productRecipe.findMany({
      where: { product: { outletId } },
      select: { productId: true, ingredientId: true, qtyPerUnit: true },
    }),
    prisma.modifierRecipe.findMany({
      where: { modifier: { group: { outletId } } },
      select: { modifierId: true, ingredientId: true, qtyDelta: true },
    }),
  ]);

  const ingredientCost = new Map<string, number>();
  for (const i of ingredients) ingredientCost.set(i.id, i.costPerUnit);

  const productRecipe = new Map<string, { ingredientId: string; qty: Prisma.Decimal }[]>();
  for (const r of productRecipes) {
    const list = productRecipe.get(r.productId) ?? [];
    list.push({ ingredientId: r.ingredientId, qty: D(r.qtyPerUnit) });
    productRecipe.set(r.productId, list);
  }

  const modifierRecipe = new Map<string, { ingredientId: string; qty: Prisma.Decimal }[]>();
  for (const r of modifierRecipes) {
    const list = modifierRecipe.get(r.modifierId) ?? [];
    list.push({ ingredientId: r.ingredientId, qty: D(r.qtyDelta) });
    modifierRecipe.set(r.modifierId, list);
  }

  return { ingredientCost, productRecipe, modifierRecipe };
}

/** COGS (integer rupiah) for a single order line using the pre-loaded cost book. */
export function lineCogs(book: CostBook, item: OrderItemForCogs): number {
  if (!item.productId) return 0;
  const perIngredient = new Map<string, Prisma.Decimal>();

  for (const r of book.productRecipe.get(item.productId) ?? []) {
    perIngredient.set(r.ingredientId, (perIngredient.get(r.ingredientId) ?? D(0)).add(r.qty));
  }

  const mods = Array.isArray(item.modifiersSnapshot)
    ? (item.modifiersSnapshot as { modifierId?: string }[])
    : [];
  for (const m of mods) {
    if (!m.modifierId) continue;
    for (const r of book.modifierRecipe.get(m.modifierId) ?? []) {
      perIngredient.set(r.ingredientId, (perIngredient.get(r.ingredientId) ?? D(0)).add(r.qty));
    }
  }

  let cost = D(0);
  for (const [ingredientId, qty] of perIngredient) {
    const unit = book.ingredientCost.get(ingredientId) ?? 0;
    cost = cost.add(qty.mul(unit));
  }
  return Math.round(cost.mul(item.qty).toNumber());
}
