import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer } from '../helpers';

let t: string;
beforeAll(async () => {
  t = await login('admin');
});

const today = new Date().toISOString().slice(0, 10);

describe('reports', () => {
  it('summary returns sales, cogs, margin, byPaymentMethod', async () => {
    const res = await api.get(`/v1/reports/summary?date=${today}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('grossSales');
    expect(res.body).toHaveProperty('cogs');
    expect(res.body).toHaveProperty('grossMargin');
    expect(res.body).toHaveProperty('byPaymentMethod');
  });

  it('summary margin = gross − cogs', async () => {
    const res = await api.get(`/v1/reports/summary?date=${today}`).set(bearer(t));
    expect(res.body.grossMargin).toBe(res.body.grossSales - res.body.cogs);
  });

  it('summary defaults to today when date omitted', async () => {
    const res = await api.get('/v1/reports/summary').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(today);
  });

  it('sales-timeseries returns a 7-point series', async () => {
    const res = await api.get('/v1/reports/sales-timeseries?range=7d').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.series.length).toBe(7);
    expect(res.body.series[0]).toHaveProperty('date');
    expect(res.body.series[0]).toHaveProperty('sales');
  });

  it('sales-timeseries honours a custom range', async () => {
    const res = await api.get('/v1/reports/sales-timeseries?range=3d').set(bearer(t));
    expect(res.body.series.length).toBe(3);
  });

  it('top-products returns items sorted by qty', async () => {
    const res = await api.get('/v1/reports/top-products?range=7d').set(bearer(t));
    expect(res.status).toBe(200);
    const qtys = res.body.data.map((p: any) => p.qty);
    const sorted = [...qtys].sort((a, b) => b - a);
    expect(qtys).toEqual(sorted);
  });

  it('cogs-margin returns marginPct', async () => {
    const res = await api.get('/v1/reports/cogs-margin?range=7d').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('marginPct');
  });

  it('export returns CSV with a header row', async () => {
    const res = await api.get(`/v1/reports/export?date=${today}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/csv/);
    expect(res.text.split('\n')[0]).toContain('orderNo');
  });

  it('reports require manager/admin (kasir → 403)', async () => {
    const k = await login('kasir');
    const res = await api.get('/v1/reports/summary').set(bearer(k));
    expect(res.status).toBe(403);
  });
});
