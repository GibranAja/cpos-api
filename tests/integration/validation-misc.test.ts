import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

let t: string;
beforeAll(async () => {
  t = await login('admin');
});

describe('validation & misc', () => {
  it('unknown route → 404 envelope', async () => {
    const res = await api.get('/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('health needs no auth', async () => {
    const res = await api.get('/v1/health');
    expect(res.status).toBe(200);
  });

  it('version returns name + env', async () => {
    const res = await api.get('/v1/version');
    expect(res.body.name).toBe('kasircia-api');
    expect(res.body.env).toBe('test');
  });

  it('category create rejects blank name → 400', async () => {
    const res = await api.post('/v1/categories').set(bearer(t)).send({ name: '' });
    expect(res.status).toBe(400);
  });

  it('category create → 201', async () => {
    const res = await api.post('/v1/categories').set(bearer(t)).send({ name: 'Cat-' + uid(), sortOrder: 5 });
    expect(res.status).toBe(201);
  });

  it('product create rejects invalid imageUrl → 400', async () => {
    const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'IMG-' + uid(), basePrice: 1000, imageUrl: 'not-a-url' });
    expect(res.status).toBe(400);
  });

  it('product create rejects non-integer price → 400', async () => {
    const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'FP-' + uid(), basePrice: 100.5 });
    expect(res.status).toBe(400);
  });

  it('store-profile GET returns seeded profile', async () => {
    const res = await api.get('/v1/store-profile').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.storeProfile.qrisNmid).toBe('ID1024membr0083');
  });

  it('store-profile PUT updates fields', async () => {
    const res = await api.put('/v1/store-profile').set(bearer(t)).send({ displayName: 'Ciaaaa Matcha Cihuy', receiptFooter: 'Makasih ya!' });
    expect(res.status).toBe(200);
    expect(res.body.storeProfile.receiptFooter).toBe('Makasih ya!');
  });

  it('outlets list is scoped and non-empty', async () => {
    const res = await api.get('/v1/outlets').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it('user create rejects short password → 400', async () => {
    const res = await api.post('/v1/users').set(bearer(t)).send({ name: 'U', email: `u${uid()}@x.test`, password: '123' });
    expect(res.status).toBe(400);
  });

  it('user create → 201 and duplicate email → 409', async () => {
    const email = `u${uid()}@x.test`;
    const a = await api.post('/v1/users').set(bearer(t)).send({ name: 'U', email, password: 'password123', role: 'kasir' });
    expect(a.status).toBe(201);
    const b = await api.post('/v1/users').set(bearer(t)).send({ name: 'U2', email, password: 'password123' });
    expect(b.status).toBe(409);
  });

  it('cannot delete your own account → 400', async () => {
    const me = await api.get('/v1/auth/me').set(bearer(t));
    const res = await api.delete(`/v1/users/${me.body.user.id}`).set(bearer(t));
    expect(res.status).toBe(400);
  });

  it('modifier-groups list includes seeded groups', async () => {
    const res = await api.get('/v1/modifier-groups').set(bearer(t));
    const names = res.body.data.map((g: any) => g.name);
    expect(names).toEqual(expect.arrayContaining(['Ukuran', 'Tingkat Gula']));
  });

  it('payment-methods list returns tunai + qris', async () => {
    const res = await api.get('/v1/payment-methods').set(bearer(t));
    const codes = res.body.data.map((m: any) => m.code).sort();
    expect(codes).toEqual(['qris', 'tunai']);
  });
});

describe('rate limiting', () => {
  it('login brute-force trips 429 with Retry-After', async () => {
    const email = `bruteforce-${uid()}@x.test`;
    let sawRateLimited = false;
    let retryAfter: string | undefined;
    for (let i = 0; i < 12; i++) {
      const res = await api.post('/v1/auth/login').send({ email, password: 'wrongpass' });
      if (res.status === 429) {
        sawRateLimited = true;
        retryAfter = res.headers['retry-after'];
        break;
      }
    }
    expect(sawRateLimited).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });
});
