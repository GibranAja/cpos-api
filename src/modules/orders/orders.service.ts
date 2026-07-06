import type { Prisma, PrismaClient } from '@prisma/client';
import { newId } from '../../lib/id';
import { errors } from '../../lib/errors';
import { deductForSale, type StockWarning } from '../inventory/stock.service';

type Tx = Prisma.TransactionClient | PrismaClient;

export interface OrderItemInput {
  productId: string;
  modifierIds: string[];
  qty: number;
}

export interface CreateOrderInput {
  outletId: string;
  userId: string;
  clientId: string;
  paymentMethod: string;
  items: OrderItemInput[];
  cashReceived?: number;
  note?: string;
  shiftId?: string | null;
  /** Client business time (offline sales); defaults to now. */
  createdAt?: Date;
}

export interface PricedItem {
  productId: string;
  nameSnapshot: string;
  // modifierId included (in addition to the §10 contract fields) so COGS/recipe
  // reporting can resolve per-modifier ingredient deltas from historical orders.
  modifiersSnapshot: { modifierId: string; group: string; name: string; priceDelta: number }[];
  unitPrice: number;
  qty: number;
  lineTotal: number;
}

/**
 * Server-side money + modifier validation. Money is integer rupiah:
 * unitPrice = basePrice + Σ selected modifier priceDelta; lineTotal = unitPrice × qty;
 * total = Σ lineTotal − discount. Client-sent totals are ignored.
 */
export async function priceOrder(
  tx: Tx,
  outletId: string,
  items: OrderItemInput[],
): Promise<{ priced: PricedItem[]; subtotal: number }> {
  if (items.length === 0) throw errors.badRequest('Order has no items');

  const priced: PricedItem[] = [];
  let subtotal = 0;

  for (const item of items) {
    if (item.qty <= 0) throw errors.badRequest('Item qty must be > 0');

    const product = await tx.product.findFirst({
      where: { id: item.productId, outletId, deletedAt: null },
      include: { modifierGroups: { include: { group: { include: { modifiers: true } } } } },
    });
    if (!product) throw errors.unprocessable(`Product not found: ${item.productId}`, { productId: item.productId });
    if (!product.isActive) throw errors.unprocessable(`Product is inactive: ${product.name}`, { productId: item.productId });

    // Map of modifiers allowed for this product, by id.
    const allowed = new Map<string, { name: string; priceDelta: number; groupName: string; groupId: string }>();
    const groups = product.modifierGroups.map((pmg) => pmg.group);
    for (const g of groups) {
      for (const m of g.modifiers) {
        if (!m.deletedAt && m.isActive) {
          allowed.set(m.id, { name: m.name, priceDelta: m.priceDelta, groupName: g.name, groupId: g.id });
        }
      }
    }

    const selected = item.modifierIds ?? [];
    const perGroupCount = new Map<string, number>();
    const snapshot: PricedItem['modifiersSnapshot'] = [];
    let deltaSum = 0;

    for (const modId of selected) {
      const mod = allowed.get(modId);
      if (!mod) throw errors.unprocessable(`Modifier not valid for product: ${modId}`, { productId: item.productId, modifierId: modId });
      perGroupCount.set(mod.groupId, (perGroupCount.get(mod.groupId) ?? 0) + 1);
      deltaSum += mod.priceDelta;
      snapshot.push({ modifierId: modId, group: mod.groupName, name: mod.name, priceDelta: mod.priceDelta });
    }

    // Enforce selection rules (single/multi + required).
    for (const g of groups) {
      const count = perGroupCount.get(g.id) ?? 0;
      if (g.selection === 'single' && count > 1) {
        throw errors.unprocessable(`Group "${g.name}" allows only one option`, { groupId: g.id });
      }
      if (g.isRequired && g.isActive && !g.deletedAt && count === 0) {
        throw errors.unprocessable(`Group "${g.name}" is required`, { groupId: g.id });
      }
    }

    const unitPrice = product.basePrice + deltaSum;
    const lineTotal = unitPrice * item.qty;
    subtotal += lineTotal;

    priced.push({
      productId: product.id,
      nameSnapshot: product.name,
      modifiersSnapshot: snapshot,
      unitPrice,
      qty: item.qty,
      lineTotal,
    });
  }

  return { priced, subtotal };
}

/** Allocate the next per-outlet order number CMC-####. */
export async function nextOrderNo(tx: Tx, outletId: string): Promise<string> {
  const last = await tx.order.findFirst({
    where: { outletId },
    orderBy: { orderNo: 'desc' },
    select: { orderNo: true },
  });
  const lastNum = last?.orderNo?.startsWith('CMC-') ? parseInt(last.orderNo.slice(4), 10) : 0;
  const next = (Number.isFinite(lastNum) ? lastNum : 0) + 1;
  return `CMC-${String(next).padStart(4, '0')}`;
}

const orderInclude = { items: true } as const;

/**
 * Idempotent order creation. If an order already exists for clientId, it is
 * returned unchanged (no duplicate sale, no double deduction). Runs in a
 * transaction: money is computed server-side and the effective recipe is
 * deducted from ingredient stock, writing stock_movement(type=sale) rows.
 * Insufficient stock is allowed (may go negative) and surfaced as warnings.
 */
export async function createOrder(
  prisma: PrismaClient,
  input: CreateOrderInput,
): Promise<{ order: unknown; duplicate: boolean; warnings: StockWarning[] }> {
  const existing = await prisma.order.findUnique({ where: { clientId: input.clientId }, include: orderInclude });
  if (existing) return { order: existing, duplicate: true, warnings: [] };

  const result = await prisma.$transaction(async (tx) => {
    // Re-check inside the tx to close the race on concurrent identical syncs.
    const raced = await tx.order.findUnique({ where: { clientId: input.clientId }, include: orderInclude });
    if (raced) return { order: raced, warnings: [] as StockWarning[] };

    const { priced, subtotal } = await priceOrder(tx, input.outletId, input.items);
    const discount = 0; // v1: discounts deferred
    const total = subtotal - discount;

    if (input.paymentMethod === 'tunai' && input.cashReceived != null && input.cashReceived < total) {
      throw errors.badRequest('Cash received is less than total');
    }
    const changeGiven =
      input.paymentMethod === 'tunai' && input.cashReceived != null ? input.cashReceived - total : null;

    const orderNo = await nextOrderNo(tx, input.outletId);

    const created = await tx.order.create({
      data: {
        id: newId(),
        outletId: input.outletId,
        userId: input.userId,
        shiftId: input.shiftId ?? null,
        orderNo,
        clientId: input.clientId,
        status: 'paid',
        paymentMethod: input.paymentMethod,
        subtotal,
        discount,
        total,
        cashReceived: input.cashReceived ?? null,
        changeGiven,
        note: input.note ?? null,
        createdAt: input.createdAt ?? new Date(),
        syncedAt: new Date(),
        items: {
          create: priced.map((p) => ({
            id: newId(),
            productId: p.productId,
            nameSnapshot: p.nameSnapshot,
            modifiersSnapshot: p.modifiersSnapshot as never,
            unitPrice: p.unitPrice,
            qty: p.qty,
            lineTotal: p.lineTotal,
          })),
        },
      },
      include: orderInclude,
    });

    // Deduct effective recipe (base product_recipe + selected modifier_recipe deltas)
    // × qty per recipe-based item; insufficient stock is allowed and warned.
    const warnings = await deductForSale(
      tx,
      input.outletId,
      created.id,
      input.items.map((i) => ({ productId: i.productId, modifierIds: i.modifierIds ?? [], qty: i.qty })),
      input.userId,
    );

    return { order: created, warnings };
  });

  return { order: result.order, duplicate: false, warnings: result.warnings };
}
