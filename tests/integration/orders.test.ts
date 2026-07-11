import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer, seedRefs, uid } from '../helpers';

let t: string;
let refs: Awaited<ReturnType<typeof seedRefs>>;

beforeAll(async () => {
  t = await login('admin');
  refs = await seedRefs(t);
});

function order(body: any, key = uid()) {
  return api.post('/v1/orders').set(bearer(t)).set({ 'Idempotency-Key': key }).send(body);
}

describe('orders — money & rules', () => {
  it('computes unitPrice = base + Σ deltas (Large + Normal)', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.largeId, refs.normalId], qty: 1 }] });
    expect(res.status).toBe(201);
    expect(res.body.order.items[0].unitPrice).toBe(33000);
    expect(res.body.order.total).toBe(33000);
  });

  it('lineTotal = unitPrice × qty', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.regulerId, refs.normalId], qty: 3 }] });
    expect(res.body.order.items[0].lineTotal).toBe(28000 * 3);
    expect(res.body.order.total).toBe(84000);
  });

  it('total sums multiple line items', async () => {
    const res = await order({
      paymentMethod: 'qris',
      items: [
        { productId: refs.matchaLatteId, modifierIds: [refs.largeId, refs.normalId], qty: 2 }, // 66000
        { productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }, // 22000
      ],
    });
    expect(res.body.order.total).toBe(88000);
  });

  it('assigns CMC- prefixed order numbers', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.body.order.orderNo).toMatch(/^CMC-\d{4,}$/);
  });

  it('cash payment computes change', async () => {
    const res = await order({ paymentMethod: 'tunai', cashReceived: 50000, items: [{ productId: refs.matchaLatteId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.body.order.changeGiven).toBe(50000 - 28000);
  });

  it('blocks cash < total → 400', async () => {
    const res = await order({ paymentMethod: 'tunai', cashReceived: 1000, items: [{ productId: refs.matchaLatteId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.status).toBe(400);
  });

  it('idempotency: same key returns the same order, no duplicate', async () => {
    const key = uid();
    const a = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] }, key);
    const b = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 9 }] }, key);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.duplicate).toBe(true);
    expect(b.body.order.id).toBe(a.body.order.id);
    expect(b.body.order.total).toBe(a.body.order.total); // second payload ignored
  });

  it('missing idempotency key and clientId → 400', async () => {
    const res = await api.post('/v1/orders').set(bearer(t)).send({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.status).toBe(400);
  });

  it('rejects empty items → 400', async () => {
    const res = await order({ paymentMethod: 'qris', items: [] });
    expect(res.status).toBe(400);
  });

  it('rejects qty 0 → 400', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.regulerId, refs.normalId], qty: 0 }] });
    expect(res.status).toBe(400);
  });

  it('rejects unknown product → 422', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: '019f0000-0000-7000-8000-000000000000', modifierIds: [], qty: 1 }] });
    expect(res.status).toBe(422);
  });

  it('rejects a modifier not on the product → 422', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: ['019f0000-0000-7000-8000-000000000abc'], qty: 1 }] });
    expect(res.status).toBe(422);
  });

  it('rejects two options from a single-selection group → 422', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.largeId, refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.status).toBe(422);
  });

  it('rejects missing required group (Ukuran) → 422', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.normalId], qty: 1 }] });
    expect(res.status).toBe(422);
  });

  it('rejects invalid payment method → 400', async () => {
    const res = await order({ paymentMethod: 'bitcoin', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    expect(res.status).toBe(400);
  });

  it('stores immutable name + modifier snapshot on the line', async () => {
    const res = await order({ paymentMethod: 'qris', items: [{ productId: refs.matchaLatteId, modifierIds: [refs.largeId, refs.normalId], qty: 1 }] });
    const snap = res.body.order.items[0].modifiersSnapshot;
    expect(res.body.order.items[0].nameSnapshot).toBe('Matcha Latte');
    expect(snap.find((s: any) => s.name === 'Large').priceDelta).toBe(5000);
    expect(snap.find((s: any) => s.name === 'Large').modifierId).toBe(refs.largeId);
  });
});

describe('orders — list / detail / void', () => {
  it('lists today orders (cursor page shape)', async () => {
    const res = await api.get('/v1/orders').set(bearer(t));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body).toHaveProperty('nextCursor');
  });

  it('filters by payment method', async () => {
    const res = await api.get('/v1/orders?paymentMethod=tunai').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.data.every((o: any) => o.paymentMethod === 'tunai')).toBe(true);
  });

  it('respects limit', async () => {
    const res = await api.get('/v1/orders?limit=2').set(bearer(t));
    expect(res.body.data.length).toBeLessThanOrEqual(2);
  });

  it('filters by a valid date without error', async () => {
    const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // WIB day
    const res = await api.get(`/v1/orders?date=${today}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('rejects a malformed date → 400 (no 500)', async () => {
    const res = await api.get('/v1/orders?date=2026-13-40').set(bearer(t));
    expect(res.status).toBe(400);
  });

  it('gets an order by id', async () => {
    const created = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    const res = await api.get(`/v1/orders/${created.body.order.id}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.order.id).toBe(created.body.order.id);
  });

  it('unknown order id → 404', async () => {
    const res = await api.get('/v1/orders/019f0000-0000-7000-8000-0000000000ff').set(bearer(t));
    expect(res.status).toBe(404);
  });

  it('kasir cannot void → 403', async () => {
    const created = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    const k = await login('kasir');
    const res = await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(k)).send({ reason: 'x' });
    expect(res.status).toBe(403);
  });

  it('void requires a reason → 400', async () => {
    const created = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    const res = await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(t)).send({});
    expect(res.status).toBe(400);
  });

  it('admin voids with reason → 200 and status void', async () => {
    const created = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    const res = await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(t)).send({ reason: 'salah input' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('void');
  });

  it('double void → 409', async () => {
    const created = await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] });
    await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(t)).send({ reason: 'a' });
    const res = await api.post(`/v1/orders/${created.body.order.id}/void`).set(bearer(t)).send({ reason: 'b' });
    expect(res.status).toBe(409);
  });
});

describe('orders — batch sync', () => {
  it('creates new + dedupes existing in one batch', async () => {
    const k1 = uid();
    const k2 = uid();
    // pre-create k1
    await order({ paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] }, k1);
    const res = await api.post('/v1/orders/sync').set(bearer(t)).send({
      orders: [
        { clientId: k1, paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] },
        { clientId: k2, paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] },
      ],
    });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.results.map((r: any) => [r.clientId, r.status]));
    expect(byId[k1]).toBe('duplicate');
    expect(byId[k2]).toBe('created');
  });

  it('reports per-item rejection without failing the batch', async () => {
    const res = await api.post('/v1/orders/sync').set(bearer(t)).send({
      orders: [
        { clientId: uid(), paymentMethod: 'qris', items: [{ productId: '019f0000-0000-7000-8000-000000000000', modifierIds: [], qty: 1 }] },
        { clientId: uid(), paymentMethod: 'qris', items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 1 }] },
      ],
    });
    expect(res.status).toBe(200);
    const statuses = res.body.results.map((r: any) => r.status).sort();
    expect(statuses).toEqual(['created', 'rejected']);
  });
});
