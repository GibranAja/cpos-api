import { describe, it, expect } from 'vitest';
import { Prisma } from '@prisma/client';
import { lineCogs, type CostBook } from '../src/modules/reports/cogs.service';

const D = (v: number) => new Prisma.Decimal(v);

// Matcha Latte base: 30g matcha@300 + 150ml milk@20 + 20g sugar@15 = 12300/unit
// Large: +100ml milk@20 = +2000 ; Less Sugar: −10g sugar@15 = −150
function book(): CostBook {
  return {
    ingredientCost: new Map([
      ['matcha', 300],
      ['milk', 20],
      ['sugar', 15],
    ]),
    productRecipe: new Map([
      ['matcha-latte', [
        { ingredientId: 'matcha', qty: D(30) },
        { ingredientId: 'milk', qty: D(150) },
        { ingredientId: 'sugar', qty: D(20) },
      ]],
    ]),
    modifierRecipe: new Map([
      ['mod-large', [{ ingredientId: 'milk', qty: D(100) }]],
      ['mod-less', [{ ingredientId: 'sugar', qty: D(-10) }]],
    ]),
  };
}

describe('lineCogs — recipe-derived cost', () => {
  it('computes base recipe cost × qty', () => {
    const cogs = lineCogs(book(), { productId: 'matcha-latte', qty: 2, modifiersSnapshot: [] });
    expect(cogs).toBe(24600); // 12300 × 2
  });

  it('applies modifier ingredient deltas (Large +milk, Less Sugar −sugar)', () => {
    const cogs = lineCogs(book(), {
      productId: 'matcha-latte',
      qty: 2,
      modifiersSnapshot: [
        { modifierId: 'mod-large', group: 'Ukuran', name: 'Large', priceDelta: 5000 },
        { modifierId: 'mod-less', group: 'Tingkat Gula', name: 'Less Sugar', priceDelta: 0 },
      ],
    });
    // (12300 + 2000 − 150) × 2 = 14150 × 2
    expect(cogs).toBe(28300);
  });

  it('ignores modifiers without ingredient recipes', () => {
    const cogs = lineCogs(book(), {
      productId: 'matcha-latte',
      qty: 1,
      modifiersSnapshot: [{ modifierId: 'mod-normal', group: 'Tingkat Gula', name: 'Normal', priceDelta: 0 }],
    });
    expect(cogs).toBe(12300);
  });

  it('returns 0 for a product with no recipe', () => {
    expect(lineCogs(book(), { productId: 'unknown', qty: 3, modifiersSnapshot: [] })).toBe(0);
  });
});
