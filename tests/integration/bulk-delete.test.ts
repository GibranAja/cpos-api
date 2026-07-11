import { describe, it, expect } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

/**
 * FEAT-API-1 bulk-delete: soft-delete many by id, scoped to the caller's outlet,
 * with the same RBAC as the single delete. Cross-outlet ids must be ignored.
 */
describe('bulk-delete', () => {
  it('categories: deletes only owned rows; ignores foreign + bogus ids', async () => {
    const adminA = await login('admin');

    // Two categories in outlet A.
    const c1 = await api.post('/v1/categories').set(bearer(adminA)).send({ name: `Bulk1 ${uid()}` });
    const c2 = await api.post('/v1/categories').set(bearer(adminA)).send({ name: `Bulk2 ${uid()}` });
    expect(c1.status).toBe(201);
    expect(c2.status).toBe(201);
    const idA1 = c1.body.category.id as string;
    const idA2 = c2.body.category.id as string;

    // A category owned by a *different* outlet B.
    const outletB = await api.post('/v1/outlets').set(bearer(adminA)).send({ name: `Bulk Outlet B ${uid()}` });
    const emailB = `bulk-b-${uid()}@ciaaaa.test`;
    await api
      .post('/v1/users')
      .set(bearer(adminA))
      .send({ name: 'Bulk B', email: emailB, password: 'bulkb1234', role: 'admin', outletId: outletB.body.outlet.id });
    const adminB = (await api.post('/v1/auth/login').send({ email: emailB, password: 'bulkb1234' })).body
      .accessToken as string;
    const bCat = await api.post('/v1/categories').set(bearer(adminB)).send({ name: 'B cat' });
    const idB = bCat.body.category.id as string;

    // A-admin bulk-deletes: 2 own + 1 foreign (B) + 1 bogus → only the 2 own count.
    const res = await api
      .post('/v1/categories/bulk-delete')
      .set(bearer(adminA))
      .send({ ids: [idA1, idA2, idB, '019f0000-0000-7000-8000-0000000000zz'] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(2);

    // A's two are gone; B's is untouched.
    const listA = await api.get('/v1/categories').set(bearer(adminA));
    const aIds = listA.body.data.map((c: any) => c.id);
    expect(aIds).not.toContain(idA1);
    expect(aIds).not.toContain(idA2);

    const listB = await api.get('/v1/categories').set(bearer(adminB));
    expect(listB.body.data.map((c: any) => c.id)).toContain(idB);
  });

  it('rejects an empty id list → 400', async () => {
    const adminA = await login('admin');
    const res = await api.post('/v1/categories/bulk-delete').set(bearer(adminA)).send({ ids: [] });
    expect(res.status).toBe(400);
  });

  it('kasir cannot bulk-delete categories → 403', async () => {
    const k = await login('kasir');
    const res = await api.post('/v1/categories/bulk-delete').set(bearer(k)).send({ ids: ['x'] });
    expect(res.status).toBe(403);
  });

  it('users: bulk-delete never deletes the actor itself', async () => {
    const adminA = await login('admin');
    const me = await api.get('/v1/auth/me').set(bearer(adminA));
    const myId = me.body.user.id as string;

    const victim = await api
      .post('/v1/users')
      .set(bearer(adminA))
      .send({ name: 'Victim', email: `victim-${uid()}@ciaaaa.test`, password: 'victim1234', role: 'kasir' });
    const victimId = victim.body.user.id as string;

    const res = await api.post('/v1/users/bulk-delete').set(bearer(adminA)).send({ ids: [victimId, myId] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(1); // victim only, not self

    // Actor is still valid.
    expect((await api.get('/v1/auth/me').set(bearer(adminA))).status).toBe(200);
  });
});
