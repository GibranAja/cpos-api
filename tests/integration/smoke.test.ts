import { describe, it, expect } from 'vitest';
import { api, login, bearer, seedRefs } from '../helpers';

describe('smoke — harness + DB', () => {
  it('health responds', async () => {
    const res = await api.get('/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('admin can log in and resolve seed refs', async () => {
    const token = await login('admin');
    expect(token.length).toBeGreaterThan(50);
    const refs = await seedRefs(token);
    expect(refs.matchaLatteId).toBeTruthy();
    expect(refs.largeId).toBeTruthy();
  });

  it('catalog returns seeded products', async () => {
    const token = await login('admin');
    const res = await api.get('/v1/catalog').set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.products.length).toBeGreaterThanOrEqual(10);
  });
});
