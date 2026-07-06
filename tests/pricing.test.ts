import { describe, it, expect } from 'vitest';
import { priceOrder, nextOrderNo } from '../src/modules/orders/orders.service';

/**
 * DB-free unit tests for the server-owned money + modifier rules.
 * We stub the Prisma transaction client with just the calls priceOrder/nextOrderNo make.
 */

const OUTLET = 'outlet-1';

function makeProduct(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p-matcha',
    outletId: OUTLET,
    name: 'Matcha Latte',
    basePrice: 28000,
    isActive: true,
    deletedAt: null,
    modifierGroups: [
      {
        group: {
          id: 'g-ukuran',
          name: 'Ukuran',
          selection: 'single',
          isRequired: true,
          isActive: true,
          deletedAt: null,
          modifiers: [
            { id: 'm-reg', name: 'Reguler', priceDelta: 0, isActive: true, deletedAt: null },
            { id: 'm-large', name: 'Large', priceDelta: 5000, isActive: true, deletedAt: null },
          ],
        },
      },
      {
        group: {
          id: 'g-gula',
          name: 'Tingkat Gula',
          selection: 'single',
          isRequired: false,
          isActive: true,
          deletedAt: null,
          modifiers: [
            { id: 'm-normal', name: 'Normal', priceDelta: 0, isActive: true, deletedAt: null },
            { id: 'm-less', name: 'Less Sugar', priceDelta: 0, isActive: true, deletedAt: null },
          ],
        },
      },
    ],
    ...overrides,
  };
}

function stubTx(product: unknown) {
  return {
    product: { findFirst: async () => product },
  } as never;
}

describe('priceOrder — money math', () => {
  it('computes unitPrice = base + Σ price deltas and lineTotal × qty', async () => {
    const tx = stubTx(makeProduct());
    const { priced, subtotal } = await priceOrder(tx, OUTLET, [
      { productId: 'p-matcha', modifierIds: ['m-large', 'm-normal'], qty: 2 },
    ]);
    expect(priced[0]!.unitPrice).toBe(33000); // 28000 + 5000
    expect(priced[0]!.lineTotal).toBe(66000); // 33000 × 2
    expect(subtotal).toBe(66000);
    expect(priced[0]!.modifiersSnapshot).toEqual([
      { modifierId: 'm-large', group: 'Ukuran', name: 'Large', priceDelta: 5000 },
      { modifierId: 'm-normal', group: 'Tingkat Gula', name: 'Normal', priceDelta: 0 },
    ]);
  });

  it('rejects a modifier not belonging to the product', async () => {
    const tx = stubTx(makeProduct());
    await expect(
      priceOrder(tx, OUTLET, [{ productId: 'p-matcha', modifierIds: ['m-unknown'], qty: 1 }]),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('rejects two options from a single-selection group', async () => {
    const tx = stubTx(makeProduct());
    await expect(
      priceOrder(tx, OUTLET, [{ productId: 'p-matcha', modifierIds: ['m-reg', 'm-large'], qty: 1 }]),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('rejects when a required group has no selection', async () => {
    const tx = stubTx(makeProduct());
    await expect(
      priceOrder(tx, OUTLET, [{ productId: 'p-matcha', modifierIds: [], qty: 1 }]),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('rejects missing product', async () => {
    const tx = stubTx(null);
    await expect(
      priceOrder(tx, OUTLET, [{ productId: 'nope', modifierIds: [], qty: 1 }]),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('rejects non-positive qty', async () => {
    const tx = stubTx(makeProduct());
    await expect(
      priceOrder(tx, OUTLET, [{ productId: 'p-matcha', modifierIds: ['m-reg'], qty: 0 }]),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('nextOrderNo', () => {
  it('starts at CMC-0001 when no orders exist', async () => {
    const tx = { order: { findFirst: async () => null } } as never;
    expect(await nextOrderNo(tx, OUTLET)).toBe('CMC-0001');
  });

  it('increments and zero-pads the last order number', async () => {
    const tx = { order: { findFirst: async () => ({ orderNo: 'CMC-0041' }) } } as never;
    expect(await nextOrderNo(tx, OUTLET)).toBe('CMC-0042');
  });
});
