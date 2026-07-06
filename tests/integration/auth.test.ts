import { describe, it, expect } from 'vitest';
import { api, login, bearer, CREDS } from '../helpers';

describe('auth', () => {
  it('logs in admin with valid credentials → 200 + tokens', async () => {
    const res = await api.post('/v1/auth/login').send(CREDS.admin);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.refreshToken).toBeTruthy();
    expect(res.body.user.role).toBe('admin');
  });

  it('rejects wrong password → 401', async () => {
    const res = await api.post('/v1/auth/login').send({ email: CREDS.admin.email, password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects unknown email → 401', async () => {
    const res = await api.post('/v1/auth/login').send({ email: 'ghost@x.test', password: 'whatever' });
    expect(res.status).toBe(401);
  });

  it('rejects malformed email → 400 validation', async () => {
    const res = await api.post('/v1/auth/login').send({ email: 'not-an-email', password: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('rejects missing password → 400', async () => {
    const res = await api.post('/v1/auth/login').send({ email: CREDS.admin.email });
    expect(res.status).toBe(400);
  });

  it('GET /auth/me without token → 401', async () => {
    const res = await api.get('/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('GET /auth/me with malformed header → 401', async () => {
    const res = await api.get('/v1/auth/me').set({ Authorization: 'Token abc' });
    expect(res.status).toBe(401);
  });

  it('GET /auth/me with garbage token → 401', async () => {
    const res = await api.get('/v1/auth/me').set(bearer('garbage.token.value'));
    expect(res.status).toBe(401);
  });

  it('GET /auth/me with valid token → returns user', async () => {
    const token = await login('kasir');
    const res = await api.get('/v1/auth/me').set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(CREDS.kasir.email);
    expect(res.body.user.role).toBe('kasir');
  });

  it('does not leak password hash in user payload', async () => {
    const token = await login('admin');
    const res = await api.get('/v1/auth/me').set(bearer(token));
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.pinHash).toBeUndefined();
  });

  it('refresh with valid refresh token → new access token', async () => {
    const loginRes = await api.post('/v1/auth/login').send(CREDS.kasir);
    const res = await api.post('/v1/auth/refresh').send({ refreshToken: loginRes.body.refreshToken });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
  });

  it('refresh with an access token as refresh → 401', async () => {
    const token = await login('kasir');
    const res = await api.post('/v1/auth/refresh').send({ refreshToken: token });
    expect(res.status).toBe(401);
  });

  it('refresh with garbage → 401', async () => {
    const res = await api.post('/v1/auth/refresh').send({ refreshToken: 'x.y.z' });
    expect(res.status).toBe(401);
  });

  it('logout with token → 204', async () => {
    const token = await login('admin');
    const res = await api.post('/v1/auth/logout').set(bearer(token));
    expect(res.status).toBe(204);
  });

  it('logout without token → 401', async () => {
    const res = await api.post('/v1/auth/logout');
    expect(res.status).toBe(401);
  });
});
