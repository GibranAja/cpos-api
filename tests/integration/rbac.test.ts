import { describe, it, expect } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

describe('rbac — role guardrails', () => {
  it('kasir cannot list users (admin-only) → 403', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/users').set(bearer(t));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('admin can list users → 200', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/users').set(bearer(t));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('kasir cannot create a product (manager/admin) → 403', async () => {
    const t = await login('kasir');
    const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'X' + uid(), basePrice: 1000 });
    expect(res.status).toBe(403);
  });

  it('kasir cannot create a category → 403', async () => {
    const t = await login('kasir');
    const res = await api.post('/v1/categories').set(bearer(t)).send({ name: 'C' + uid() });
    expect(res.status).toBe(403);
  });

  it('kasir cannot create an ingredient → 403', async () => {
    const t = await login('kasir');
    const res = await api.post('/v1/ingredients').set(bearer(t)).send({ name: 'I' + uid(), uomId: 'x' });
    expect(res.status).toBe(403);
  });

  it('kasir cannot create a purchase → 403', async () => {
    const t = await login('kasir');
    const res = await api.post('/v1/purchases').set(bearer(t)).send({ items: [{ ingredientId: 'x', qty: 1, unitCost: 1 }] });
    expect(res.status).toBe(403);
  });

  it('kasir cannot make a stock adjustment → 403', async () => {
    const t = await login('kasir');
    const res = await api.post('/v1/stock-adjustments').set(bearer(t)).send({ reason: 'x', items: [{ ingredientId: 'x', qtyDelta: 1 }] });
    expect(res.status).toBe(403);
  });

  it('kasir cannot view reports → 403', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/reports/summary').set(bearer(t));
    expect(res.status).toBe(403);
  });

  it('kasir cannot view audit logs (admin-only) → 403', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/audit-logs').set(bearer(t));
    expect(res.status).toBe(403);
  });

  it('kasir CAN read catalog → 200', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/catalog').set(bearer(t));
    expect(res.status).toBe(200);
  });

  it('kasir CAN read products list → 200', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/products').set(bearer(t));
    expect(res.status).toBe(200);
  });

  it('kasir CAN read ingredients list → 200', async () => {
    const t = await login('kasir');
    const res = await api.get('/v1/ingredients').set(bearer(t));
    expect(res.status).toBe(200);
  });

  it('admin can view audit logs → 200', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/audit-logs').set(bearer(t));
    expect(res.status).toBe(200);
  });
});
