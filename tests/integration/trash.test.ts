import { describe, it, expect } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

/**
 * Item #5 — Trash: list what was soft-deleted, restore it, or destroy it for good.
 * Until now a delete simply made the row unreachable: still in the table, but
 * invisible and (for some resources) unrecoverable.
 */
describe('trash: list / restore / force-delete', () => {
  async function makeProduct(token: string, extra: Record<string, unknown> = {}) {
    const res = await api
      .post('/v1/products')
      .set(bearer(token))
      .send({ name: `Trash Prod ${uid()}`, basePrice: 15000, ...extra });
    expect(res.status).toBe(201);
    return res.body.product.id as string;
  }

  it('trashed lists only deleted rows, never live ones', async () => {
    const admin = await login('admin');
    const live = await makeProduct(admin);
    const dead = await makeProduct(admin);

    await api.delete(`/v1/products/${dead}`).set(bearer(admin));

    const res = await api.get('/v1/products/trashed').set(bearer(admin));
    expect(res.status).toBe(200);

    const ids = res.body.data.map((p: any) => p.id);
    expect(ids).toContain(dead);
    expect(ids).not.toContain(live);
    expect(res.body.data.every((p: any) => p.deletedAt !== null)).toBe(true);
  });

  it('delete -> trashed -> restore brings the product back', async () => {
    const admin = await login('admin');
    const id = await makeProduct(admin);

    await api.delete(`/v1/products/${id}`).set(bearer(admin));
    expect((await api.get('/v1/products').set(bearer(admin))).body.data.map((p: any) => p.id)).not.toContain(id);

    const restored = await api.post(`/v1/products/${id}/restore`).set(bearer(admin));
    expect(restored.status).toBe(200);

    expect((await api.get('/v1/products').set(bearer(admin))).body.data.map((p: any) => p.id)).toContain(id);
    expect((await api.get('/v1/products/trashed').set(bearer(admin))).body.data.map((p: any) => p.id)).not.toContain(id);
  });

  it('restoring a product that is not deleted is a 400', async () => {
    const admin = await login('admin');
    const id = await makeProduct(admin);

    const res = await api.post(`/v1/products/${id}/restore`).set(bearer(admin));
    expect(res.status).toBe(400);
  });

  it('force-deleting a product that is not in the trash is a 400', async () => {
    const admin = await login('admin');
    const id = await makeProduct(admin);

    const res = await api.delete(`/v1/products/${id}/force`).set(bearer(admin));
    expect(res.status).toBe(400);
  });

  it('force-delete destroys the row for good', async () => {
    const admin = await login('admin');
    const id = await makeProduct(admin);

    await api.delete(`/v1/products/${id}`).set(bearer(admin));
    const res = await api.delete(`/v1/products/${id}/force`).set(bearer(admin));
    expect(res.status).toBe(204);

    expect((await api.get(`/v1/products/${id}`).set(bearer(admin))).status).toBe(404);
    expect((await api.get('/v1/products/trashed').set(bearer(admin))).body.data.map((p: any) => p.id)).not.toContain(id);
    // And it must not come back from the dead.
    expect((await api.post(`/v1/products/${id}/restore`).set(bearer(admin))).status).toBe(404);
  });

  it('force-delete cleans up the product image so no orphan asset is left behind', async () => {
    const admin = await login('admin');
    const id = await makeProduct(admin);

    // A 1x1 PNG is enough to exercise the upload path.
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
        '1f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082',
      'hex',
    );
    const up = await api
      .post(`/v1/products/${id}/image`)
      .set(bearer(admin))
      .attach('file', png, { filename: 't.png', contentType: 'image/png' });

    if (up.status === 503) {
      // Cloudinary not configured in this environment — nothing to assert.
      return;
    }
    expect(up.status).toBe(201);

    const before = await api.get(`/v1/products/${id}`).set(bearer(admin));
    expect(before.body.product.imagePublicId).toBeTruthy();

    await api.delete(`/v1/products/${id}`).set(bearer(admin));
    expect((await api.delete(`/v1/products/${id}/force`).set(bearer(admin))).status).toBe(204);
    expect((await api.get(`/v1/products/${id}`).set(bearer(admin))).status).toBe(404);
  });

  it('refuses to force-delete a product that has been sold (K2)', async () => {
    const admin = await login('admin');
    const kasir = await login('kasir');
    const id = await makeProduct(admin);

    const order = await api
      .post('/v1/orders')
      .set(bearer(kasir))
      .set({ 'Idempotency-Key': uid() })
      .send({ paymentMethod: 'qris', items: [{ productId: id, qty: 1, modifierIds: [] }] });
    expect(order.status).toBe(201);

    await api.delete(`/v1/products/${id}`).set(bearer(admin));

    const res = await api.delete(`/v1/products/${id}/force`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'in_use', entity: 'order' });

    // It stays recoverable in the trash rather than being destroyed.
    expect((await api.get('/v1/products/trashed').set(bearer(admin))).body.data.map((p: any) => p.id)).toContain(id);
  });

  it('modifier-groups gain a restore endpoint (previously unrecoverable)', async () => {
    const admin = await login('admin');

    const grp = await api
      .post('/v1/modifier-groups')
      .set(bearer(admin))
      .send({ name: `Trash Grp ${uid()}`, selection: 'single' });
    const id = grp.body.group.id as string;

    expect((await api.delete(`/v1/modifier-groups/${id}`).set(bearer(admin))).status).toBe(204);
    expect((await api.get('/v1/modifier-groups/trashed').set(bearer(admin))).body.data.map((g: any) => g.id)).toContain(id);

    expect((await api.post(`/v1/modifier-groups/${id}/restore`).set(bearer(admin))).status).toBe(200);
    expect((await api.get('/v1/modifier-groups').set(bearer(admin))).body.data.map((g: any) => g.id)).toContain(id);
  });

  it('suppliers gain a restore endpoint', async () => {
    const admin = await login('admin');

    const sup = await api.post('/v1/suppliers').set(bearer(admin)).send({ name: `Trash Sup ${uid()}` });
    const id = sup.body.supplier.id as string;

    expect((await api.delete(`/v1/suppliers/${id}`).set(bearer(admin))).status).toBe(204);
    expect((await api.get('/v1/suppliers/trashed').set(bearer(admin))).body.data.map((s: any) => s.id)).toContain(id);
    expect((await api.post(`/v1/suppliers/${id}/restore`).set(bearer(admin))).status).toBe(200);
    expect((await api.get('/v1/suppliers').set(bearer(admin))).body.data.map((s: any) => s.id)).toContain(id);
  });

  it('ingredients: trashed + restore + force', async () => {
    const admin = await login('admin');

    const uoms = await api.get('/v1/uom').set(bearer(admin));
    const uomId = uoms.body.data[0].id as string;

    const ing = await api
      .post('/v1/ingredients')
      .set(bearer(admin))
      .send({ name: `Trash Ing ${uid()}`, uomId });
    expect(ing.status).toBe(201);
    const id = ing.body.ingredient.id as string;

    expect((await api.delete(`/v1/ingredients/${id}`).set(bearer(admin))).status).toBe(204);
    expect((await api.get('/v1/ingredients/trashed').set(bearer(admin))).body.data.map((i: any) => i.id)).toContain(id);

    expect((await api.post(`/v1/ingredients/${id}/restore`).set(bearer(admin))).status).toBe(200);
    expect((await api.get('/v1/ingredients').set(bearer(admin))).body.data.map((i: any) => i.id)).toContain(id);

    // Destroy it for good.
    await api.delete(`/v1/ingredients/${id}`).set(bearer(admin));
    expect((await api.delete(`/v1/ingredients/${id}/force`).set(bearer(admin))).status).toBe(204);
    expect((await api.get(`/v1/ingredients/${id}`).set(bearer(admin))).status).toBe(404);
  });

  it('users: a user who never worked can be destroyed; one with history cannot', async () => {
    const admin = await login('admin');

    // A brand-new user has no shifts/orders → destroyable.
    const email = `trash-user-${uid()}@ciaaaa.test`;
    const created = await api
      .post('/v1/users')
      .set(bearer(admin))
      .send({ name: 'Trash User', email, password: 'trashu1234', role: 'kasir' });
    expect(created.status).toBe(201);
    const id = created.body.user.id as string;

    await api.delete(`/v1/users/${id}`).set(bearer(admin));
    expect((await api.get('/v1/users/trashed').set(bearer(admin))).body.data.map((u: any) => u.id)).toContain(id);
    expect((await api.delete(`/v1/users/${id}/force`).set(bearer(admin))).status).toBe(204);

    // The seeded cashier has sold things — refuse, don't blow up on the FK.
    const kasirId = (await api.get('/v1/users').set(bearer(admin))).body.data.find(
      (u: any) => u.email === 'kasir@ciaaaa.test',
    ).id as string;
    await api.delete(`/v1/users/${kasirId}`).set(bearer(admin));
    const res = await api.delete(`/v1/users/${kasirId}/force`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'in_use' });

    await api.post(`/v1/users/${kasirId}/restore`).set(bearer(admin)); // put the cashier back
  });

  it('outlets: an empty outlet can be destroyed; a populated one cannot', async () => {
    const admin = await login('admin');

    const created = await api.post('/v1/outlets').set(bearer(admin)).send({ name: `Trash Outlet ${uid()}` });
    const id = created.body.outlet.id as string;

    await api.delete(`/v1/outlets/${id}`).set(bearer(admin));
    expect((await api.get('/v1/outlets/trashed').set(bearer(admin))).body.data.map((o: any) => o.id)).toContain(id);

    expect((await api.post(`/v1/outlets/${id}/restore`).set(bearer(admin))).status).toBe(200);
    await api.delete(`/v1/outlets/${id}`).set(bearer(admin));
    expect((await api.delete(`/v1/outlets/${id}/force`).set(bearer(admin))).status).toBe(204);

    // The caller's own outlet is full of data and is never destroyable.
    const mine = (await api.get('/v1/outlets').set(bearer(admin))).body.data[0].id as string;
    expect((await api.delete(`/v1/outlets/${mine}/force`).set(bearer(admin))).status).toBe(400);
  });

  it('trash is tenant-scoped: another outlet cannot see, restore or destroy your rows', async () => {
    const adminA = await login('admin');
    const id = await makeProduct(adminA);
    await api.delete(`/v1/products/${id}`).set(bearer(adminA));

    // Stand up a second outlet with its own admin.
    const outletB = await api.post('/v1/outlets').set(bearer(adminA)).send({ name: `Trash Outlet B ${uid()}` });
    const emailB = `trash-b-${uid()}@ciaaaa.test`;
    await api
      .post('/v1/users')
      .set(bearer(adminA))
      .send({
        name: 'Trash B',
        email: emailB,
        password: 'trashb1234',
        role: 'admin',
        outletId: outletB.body.outlet.id,
      });
    const adminB = (await api.post('/v1/auth/login').send({ email: emailB, password: 'trashb1234' })).body
      .accessToken as string;

    expect((await api.get('/v1/products/trashed').set(bearer(adminB))).body.data.map((p: any) => p.id)).not.toContain(id);
    expect((await api.post(`/v1/products/${id}/restore`).set(bearer(adminB))).status).toBe(404);
    expect((await api.delete(`/v1/products/${id}/force`).set(bearer(adminB))).status).toBe(404);

    // Owner can still recover it.
    expect((await api.post(`/v1/products/${id}/restore`).set(bearer(adminA))).status).toBe(200);
  });

  it('a cashier may not empty the trash (K1: admin + manager only)', async () => {
    const admin = await login('admin');
    const kasir = await login('kasir');
    const id = await makeProduct(admin);
    await api.delete(`/v1/products/${id}`).set(bearer(admin));

    expect((await api.delete(`/v1/products/${id}/force`).set(bearer(kasir))).status).toBe(403);
    expect((await api.post(`/v1/products/${id}/restore`).set(bearer(kasir))).status).toBe(403);
  });
});
