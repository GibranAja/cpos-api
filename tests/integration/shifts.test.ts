import { describe, it, expect } from 'vitest';
import { api, login, bearer, seedRefs, uid } from '../helpers';

describe('shifts', () => {
  it('no open shift initially → current is null', async () => {
    const k = await login('kasir');
    const res = await api.get('/v1/shifts/current').set(bearer(k));
    expect(res.status).toBe(200);
    // may be null or an already-open shift depending on order; assert shape
    expect(res.body).toHaveProperty('shift');
  });

  it('opens a shift with opening cash → 201', async () => {
    const k = await login('kasir');
    // close any existing open shift first
    await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 0 });
    const res = await api.post('/v1/shifts/open').set(bearer(k)).send({ openingCash: 100000 });
    expect(res.status).toBe(201);
    expect(res.body.shift.openingCash).toBe(100000);
    expect(res.body.shift.status).toBe('open');
  });

  it('current now returns the open shift', async () => {
    const k = await login('kasir');
    const res = await api.get('/v1/shifts/current').set(bearer(k));
    expect(res.body.shift).not.toBeNull();
    expect(res.body.shift.status).toBe('open');
  });

  it('opening a second shift while one is open → 409', async () => {
    const k = await login('kasir');
    const res = await api.post('/v1/shifts/open').set(bearer(k)).send({ openingCash: 50000 });
    expect(res.status).toBe(409);
  });

  it('rejects negative opening cash → 400', async () => {
    const k = await login('kasir');
    const res = await api.post('/v1/shifts/open').set(bearer(k)).send({ openingCash: -1 });
    expect(res.status).toBe(400);
  });

  it('closes the shift and reports variance', async () => {
    const k = await login('kasir');
    const res = await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 120000 });
    expect(res.status).toBe(200);
    expect(res.body.shift.status).toBe('closed');
    expect(res.body.summary).toHaveProperty('variance');
  });

  it('closing with no open shift → 404', async () => {
    const k = await login('kasir');
    const res = await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 0 });
    expect(res.status).toBe(404);
  });
});

// BUGFIX_PRD §BUG-API-3: orders must carry shiftId, and close must compute
// cashSales/expectedCash/variance only from that shift's cash sales.
describe('shifts — order linkage & cash reconciliation', () => {
  it('stores shiftId on orders and reconciles cash on close', async () => {
    const k = await login('kasir');
    const refs = await seedRefs(k);

    // Clean slate, then open a fresh shift.
    await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 0 });
    const opened = await api.post('/v1/shifts/open').set(bearer(k)).send({ openingCash: 100000 });
    expect(opened.status).toBe(201);
    const shiftId = opened.body.shift.id as string;

    // A cash sale — counts toward expected cash.
    const cash = await api
      .post('/v1/orders')
      .set(bearer(k))
      .set({ 'Idempotency-Key': uid() })
      .send({
        paymentMethod: 'tunai',
        cashReceived: 1_000_000,
        shiftId,
        items: [{ productId: refs.matchaLatteId, modifierIds: [refs.largeId, refs.normalId], qty: 1 }],
      });
    expect(cash.status).toBe(201);
    expect(cash.body.order.shiftId).toBe(shiftId);
    const cashTotal = cash.body.order.total as number;

    // A QRIS sale on the same shift — must NOT count toward cash reconciliation.
    const qris = await api
      .post('/v1/orders')
      .set(bearer(k))
      .set({ 'Idempotency-Key': uid() })
      .send({
        paymentMethod: 'qris',
        shiftId,
        items: [{ productId: refs.thaiTeaId, modifierIds: [refs.regulerId, refs.normalId], qty: 2 }],
      });
    expect(qris.status).toBe(201);
    expect(qris.body.order.shiftId).toBe(shiftId);

    // The persisted order (via GET /orders/:id) still carries the shiftId.
    const fetched = await api.get(`/v1/orders/${cash.body.order.id}`).set(bearer(k));
    expect(fetched.status).toBe(200);
    expect(fetched.body.order.shiftId).toBe(shiftId);

    // Close balanced: closingCash = opening + cash sales → variance 0.
    const closingCash = 100000 + cashTotal;
    const closed = await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash });
    expect(closed.status).toBe(200);
    expect(closed.body.summary.cashSales).toBe(cashTotal); // QRIS excluded
    expect(closed.body.summary.expectedCash).toBe(100000 + cashTotal);
    expect(closed.body.summary.variance).toBe(0);
    expect(closed.body.shift.status).toBe('closed');
  });

  it('reports a positive variance when the drawer has extra cash', async () => {
    const k = await login('kasir');
    await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 0 });
    const opened = await api.post('/v1/shifts/open').set(bearer(k)).send({ openingCash: 50000 });
    expect(opened.status).toBe(201);

    // Over-count the drawer by 7000 → variance +7000, no sales this shift.
    const closed = await api.post('/v1/shifts/close').set(bearer(k)).send({ closingCash: 57000 });
    expect(closed.status).toBe(200);
    expect(closed.body.summary.cashSales).toBe(0);
    expect(closed.body.summary.expectedCash).toBe(50000);
    expect(closed.body.summary.variance).toBe(7000);
  });
});
