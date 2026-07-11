import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

/**
 * Cross-outlet IDOR guard (security audit): manager-managed catalog entities must
 * be writable only within the caller's own outlet. Reads are already outlet-scoped,
 * so an unscoped write-by-id would be a confused-deputy / IDOR.
 */
describe('tenant isolation — no cross-outlet writes by id', () => {
  let adminA: string;
  let adminB: string;
  let categoryInB: string;

  beforeAll(async () => {
    adminA = await login('admin'); // seeded admin → outlet A

    // Spin up a second outlet with its own admin.
    const outletB = await api
      .post('/v1/outlets')
      .set(bearer(adminA))
      .send({ name: `Outlet B ${uid()}` });
    expect(outletB.status).toBe(201);
    const outletBId = outletB.body.outlet.id as string;

    const email = `admin-b-${uid()}@ciaaaa.test`;
    const created = await api
      .post('/v1/users')
      .set(bearer(adminA))
      .send({ name: 'Admin B', email, password: 'adminb1234', role: 'admin', outletId: outletBId });
    expect(created.status).toBe(201);

    const loginB = await api.post('/v1/auth/login').send({ email, password: 'adminb1234' });
    expect(loginB.status).toBe(200);
    adminB = loginB.body.accessToken as string;

    // Outlet B's admin creates a category in outlet B.
    const cat = await api.post('/v1/categories').set(bearer(adminB)).send({ name: 'B-only' });
    expect(cat.status).toBe(201);
    categoryInB = cat.body.category.id as string;
  });

  it("outlet A admin cannot PATCH outlet B's category → 404", async () => {
    const res = await api
      .patch(`/v1/categories/${categoryInB}`)
      .set(bearer(adminA))
      .send({ name: 'hijacked' });
    expect(res.status).toBe(404);
  });

  it("outlet A admin cannot DELETE outlet B's category → 404", async () => {
    const res = await api.delete(`/v1/categories/${categoryInB}`).set(bearer(adminA));
    expect(res.status).toBe(404);
  });

  it("outlet B's category is untouched and still visible to outlet B", async () => {
    const res = await api.get('/v1/categories').set(bearer(adminB));
    expect(res.status).toBe(200);
    const found = res.body.data.find((c: any) => c.id === categoryInB);
    expect(found?.name).toBe('B-only'); // not "hijacked", not deleted
  });
});
