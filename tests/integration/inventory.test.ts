import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer, uid, seedRefs } from '../helpers';

let t: string;
let uomG: string;
let uomMl: string;

beforeAll(async () => {
  t = await login('admin');
  const res = await api.get('/v1/uom').set(bearer(t));
  uomG = res.body.data.find((u: any) => u.code === 'g').id;
  uomMl = res.body.data.find((u: any) => u.code === 'ml').id;
});

async function makeIngredient(over: any = {}) {
  const res = await api.post('/v1/ingredients').set(bearer(t)).send({
    name: 'Ing-' + uid(),
    uomId: uomG,
    currentStock: 1000,
    reorderLevel: 100,
    costPerUnit: 10,
    ...over,
  });
  return res;
}

async function makeProduct(over: any = {}) {
  const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'Prod-' + uid(), basePrice: 10000, ...over });
  return res.body.product;
}

describe('inventory — uom & ingredients', () => {
  it('lists seeded UoM (ml, g, pcs)', async () => {
    const res = await api.get('/v1/uom').set(bearer(t));
    const codes = res.body.data.map((u: any) => u.code);
    expect(codes).toEqual(expect.arrayContaining(['ml', 'g', 'pcs']));
  });

  it('creates an ingredient → 201 with version 0', async () => {
    const res = await makeIngredient();
    expect(res.status).toBe(201);
    expect(res.body.ingredient.version).toBe(0);
    expect(res.body.ingredient.currentStock).toBe('1000');
  });

  it('rejects duplicate ingredient name → 409', async () => {
    const name = 'DupIng-' + uid();
    await api.post('/v1/ingredients').set(bearer(t)).send({ name, uomId: uomG, currentStock: 0 });
    const res = await api.post('/v1/ingredients').set(bearer(t)).send({ name, uomId: uomG, currentStock: 0 });
    expect(res.status).toBe(409);
  });

  it('rejects negative currentStock → 400', async () => {
    const res = await api.post('/v1/ingredients').set(bearer(t)).send({ name: 'Neg-' + uid(), uomId: uomG, currentStock: -5 });
    expect(res.status).toBe(400);
  });

  it('unknown ingredient id → 404', async () => {
    const res = await api.get('/v1/ingredients/019f0000-0000-7000-8000-0000000000aa').set(bearer(t));
    expect(res.status).toBe(404);
  });
});

describe('inventory — recipes & uom consistency', () => {
  it('sets a base recipe (PUT) → 200', async () => {
    const ing = (await makeIngredient()).body.ingredient;
    const prod = await makeProduct();
    const res = await api.put(`/v1/product-recipes/${prod.id}`).set(bearer(t)).send({ lines: [{ ingredientId: ing.id, qtyPerUnit: 5, uomId: uomG }] });
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
  });

  it('rejects recipe line with mismatched UoM → 422', async () => {
    const ing = (await makeIngredient()).body.ingredient; // uom = g
    const prod = await makeProduct();
    const res = await api.put(`/v1/product-recipes/${prod.id}`).set(bearer(t)).send({ lines: [{ ingredientId: ing.id, qtyPerUnit: 5, uomId: uomMl }] });
    expect(res.status).toBe(422);
  });

  it('rejects recipe for unknown product → 404', async () => {
    const ing = (await makeIngredient()).body.ingredient;
    const res = await api.put('/v1/product-recipes/019f0000-0000-7000-8000-0000000000bb').set(bearer(t)).send({ lines: [{ ingredientId: ing.id, qtyPerUnit: 1, uomId: uomG }] });
    expect(res.status).toBe(404);
  });
});

describe('inventory — purchases (restock)', () => {
  it('restock increases stock and writes a purchase-type ledger row', async () => {
    const ing = (await makeIngredient({ currentStock: 100 })).body.ingredient;
    const res = await api.post('/v1/purchases').set(bearer(t)).send({ items: [{ ingredientId: ing.id, qty: 50, unitCost: 12 }] });
    expect(res.status).toBe(201);
    expect(res.body.purchase.total).toBe(600);
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('150');
    const led = await api.get(`/v1/stock-movements?ingredientId=${ing.id}&type=purchase`).set(bearer(t));
    expect(led.body.data[0].qtyDelta).toBe('50');
    expect(led.body.data[0].balanceAfter).toBe('150');
  });

  it('rejects purchase referencing unknown ingredient → 422', async () => {
    const res = await api.post('/v1/purchases').set(bearer(t)).send({ items: [{ ingredientId: '019f0000-0000-7000-8000-0000000000cc', qty: 1, unitCost: 1 }] });
    expect(res.status).toBe(422);
  });
});

describe('inventory — adjustments & waste', () => {
  it('positive adjustment increases stock + ledger', async () => {
    const ing = (await makeIngredient({ currentStock: 200 })).body.ingredient;
    const res = await api.post('/v1/stock-adjustments').set(bearer(t)).send({ reason: 'count fix', items: [{ ingredientId: ing.id, qtyDelta: 30 }] });
    expect(res.status).toBe(201);
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('230');
  });

  it('negative adjustment decreases stock', async () => {
    const ing = (await makeIngredient({ currentStock: 200 })).body.ingredient;
    await api.post('/v1/stock-adjustments').set(bearer(t)).send({ reason: 'spoil', items: [{ ingredientId: ing.id, qtyDelta: -50 }] });
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('150');
  });

  it('adjustment requires a reason → 400', async () => {
    const ing = (await makeIngredient()).body.ingredient;
    const res = await api.post('/v1/stock-adjustments').set(bearer(t)).send({ items: [{ ingredientId: ing.id, qtyDelta: 1 }] });
    expect(res.status).toBe(400);
  });

  it('waste logs negative movement of type waste', async () => {
    const ing = (await makeIngredient({ currentStock: 300 })).body.ingredient;
    const res = await api.post('/v1/stock-adjustments/waste').set(bearer(t)).send({ items: [{ ingredientId: ing.id, qty: 20, note: 'tumpah' }] });
    expect(res.status).toBe(201);
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('280');
    const led = await api.get(`/v1/stock-movements?ingredientId=${ing.id}&type=waste`).set(bearer(t));
    expect(led.body.data[0].qtyDelta).toBe('-20');
  });
});

describe('inventory — low-stock & summary', () => {
  it('flags an ingredient at/below reorder level', async () => {
    const ing = (await makeIngredient({ currentStock: 50, reorderLevel: 100 })).body.ingredient;
    const res = await api.get('/v1/inventory/low-stock').set(bearer(t));
    expect(res.body.data.some((i: any) => i.id === ing.id)).toBe(true);
  });

  it('does not flag an ingredient above reorder level', async () => {
    const ing = (await makeIngredient({ currentStock: 500, reorderLevel: 100 })).body.ingredient;
    const res = await api.get('/v1/inventory/low-stock').set(bearer(t));
    expect(res.body.data.some((i: any) => i.id === ing.id)).toBe(false);
  });

  it('summary returns valuation and counts', async () => {
    const res = await api.get('/v1/inventory/summary').set(bearer(t));
    expect(res.status).toBe(200);
    expect(typeof res.body.valuation).toBe('number');
    expect(res.body.ingredientCount).toBeGreaterThan(0);
  });
});

describe('inventory — auto deduction on sale', () => {
  async function buildSellable() {
    const ing = (await makeIngredient({ currentStock: 100, costPerUnit: 100 })).body.ingredient;
    const refs = await seedRefs(t);
    const prod = await makeProduct({ basePrice: 15000, modifierGroupIds: [] });
    await api.put(`/v1/product-recipes/${prod.id}`).set(bearer(t)).send({ lines: [{ ingredientId: ing.id, qtyPerUnit: 10, uomId: uomG }] });
    return { ing, prod, refs };
  }

  it('deducts effective recipe × qty and writes sale ledger', async () => {
    const { ing, prod } = await buildSellable();
    const res = await api.post('/v1/orders').set(bearer(t)).set({ 'Idempotency-Key': uid() }).send({ paymentMethod: 'qris', items: [{ productId: prod.id, modifierIds: [], qty: 3 }] });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([]);
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('70'); // 100 - 10*3
  });

  it('insufficient stock = allow + warn (goes negative, sale succeeds)', async () => {
    const { ing, prod } = await buildSellable(); // 100 stock, 10/unit
    const res = await api.post('/v1/orders').set(bearer(t)).set({ 'Idempotency-Key': uid() }).send({ paymentMethod: 'qris', items: [{ productId: prod.id, modifierIds: [], qty: 12 }] }); // needs 120
    expect(res.status).toBe(201);
    expect(res.body.warnings.length).toBe(1);
    expect(res.body.warnings[0].ingredientId).toBe(ing.id);
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('-20');
  });

  it('void restores deducted stock', async () => {
    const { ing, prod } = await buildSellable();
    const created = await api.post('/v1/orders').set(bearer(t)).set({ 'Idempotency-Key': uid() }).send({ paymentMethod: 'qris', items: [{ productId: prod.id, modifierIds: [], qty: 4 }] });
    const before = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(before.body.ingredient.currentStock).toBe('60'); // 100 - 40
    await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(t)).send({ reason: 'test' });
    const after = await api.get(`/v1/ingredients/${ing.id}`).set(bearer(t));
    expect(after.body.ingredient.currentStock).toBe('100');
  });
});
