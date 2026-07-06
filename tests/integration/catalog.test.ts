import { describe, it, expect } from 'vitest';
import { api, login, bearer } from '../helpers';

describe('catalog', () => {
  it('requires auth → 401', async () => {
    const res = await api.get('/v1/catalog');
    expect(res.status).toBe(401);
  });

  it('returns storeProfile, categories, products, paymentMethods, serverTime, version', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/catalog').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.storeProfile.displayName).toBe('Ciaaaa Matcha Cihuy');
    expect(res.body.categories.length).toBeGreaterThanOrEqual(4);
    expect(res.body.products.length).toBeGreaterThanOrEqual(10);
    expect(res.body.paymentMethods.map((m: any) => m.code).sort()).toEqual(['qris', 'tunai']);
    expect(res.body.serverTime).toBeTruthy();
    expect(res.body.version).toBeGreaterThanOrEqual(1);
  });

  it('every product carries base price and modifier groups', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/catalog').set(bearer(t));
    const p = res.body.products.find((x: any) => x.name === 'Matcha Latte');
    expect(p.basePrice).toBe(28000);
    const groups = p.modifierGroups.map((g: any) => g.name).sort();
    expect(groups).toEqual(['Tingkat Gula', 'Ukuran']);
    const ukuran = p.modifierGroups.find((g: any) => g.name === 'Ukuran');
    expect(ukuran.modifiers.find((m: any) => m.name === 'Large').priceDelta).toBe(5000);
  });

  it('sends a strong ETag header', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/catalog').set(bearer(t));
    expect(res.headers.etag).toMatch(/^"cat-/);
  });

  it('If-None-Match with current ETag → 304', async () => {
    const t = await login('admin');
    const first = await api.get('/v1/catalog').set(bearer(t));
    const etag = first.headers.etag;
    const second = await api.get('/v1/catalog').set(bearer(t)).set({ 'If-None-Match': etag });
    expect(second.status).toBe(304);
  });

  it('If-None-Match with stale ETag → 200 (fresh body)', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/catalog').set(bearer(t)).set({ 'If-None-Match': '"cat-999-deadbeef"' });
    expect(res.status).toBe(200);
    expect(res.body.products).toBeTruthy();
  });

  it('updatedSince delta returns a (possibly empty) product set with a fresh body', async () => {
    const t = await login('admin');
    const future = new Date(Date.now() + 3600_000).toISOString();
    const res = await api.get(`/v1/catalog?updatedSince=${encodeURIComponent(future)}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.products.length).toBe(0); // nothing changed after "future"
  });

  it('rejects invalid updatedSince → 400', async () => {
    const t = await login('admin');
    const res = await api.get('/v1/catalog?updatedSince=not-a-date').set(bearer(t));
    expect(res.status).toBe(400);
  });
});
