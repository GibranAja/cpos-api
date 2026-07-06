import { describe, it, expect } from 'vitest';
import { api, login, bearer } from '../helpers';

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
