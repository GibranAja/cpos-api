import { describe, it, expect } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

/**
 * Item #10 — deleting a record that is still referenced must be refused with a
 * structured 409 the dashboard can turn into "masih dipakai oleh N produk",
 * instead of silently leaving dangling references behind.
 */
describe('relation guard on delete', () => {
  it('categories: refuses to delete a category still used by a product', async () => {
    const admin = await login('admin');

    const cat = await api.post('/v1/categories').set(bearer(admin)).send({ name: `Guard Cat ${uid()}` });
    const categoryId = cat.body.category.id as string;

    const prod = await api
      .post('/v1/products')
      .set(bearer(admin))
      .send({ name: `Guard Prod ${uid()}`, basePrice: 10000, categoryId });
    expect(prod.status).toBe(201);

    const res = await api.delete(`/v1/categories/${categoryId}`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'in_use', entity: 'product' });
    expect(res.body.error.details.count).toBeGreaterThan(0);

    // Still alive — the refusal must not have half-deleted it.
    const list = await api.get('/v1/categories').set(bearer(admin));
    expect(list.body.data.map((c: any) => c.id)).toContain(categoryId);
  });

  it('modifier-groups: refuses to delete a group still attached to a product', async () => {
    const admin = await login('admin');

    const grp = await api
      .post('/v1/modifier-groups')
      .set(bearer(admin))
      .send({ name: `Guard Grp ${uid()}`, selection: 'single' });
    const groupId = grp.body.group.id as string;

    await api
      .post('/v1/products')
      .set(bearer(admin))
      .send({ name: `Guard Prod G ${uid()}`, basePrice: 9000, modifierGroupIds: [groupId] });

    const res = await api.delete(`/v1/modifier-groups/${groupId}`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'in_use', entity: 'product' });
  });

  it('categories: an unused category deletes fine and lands in trash', async () => {
    const admin = await login('admin');

    const cat = await api.post('/v1/categories').set(bearer(admin)).send({ name: `Free Cat ${uid()}` });
    const categoryId = cat.body.category.id as string;

    expect((await api.delete(`/v1/categories/${categoryId}`).set(bearer(admin))).status).toBe(204);

    const trashed = await api.get('/v1/categories/trashed').set(bearer(admin));
    expect(trashed.status).toBe(200);
    expect(trashed.body.data.map((c: any) => c.id)).toContain(categoryId);
  });

  it('categories: a category used only by an already-deleted product can be deleted', async () => {
    const admin = await login('admin');

    const cat = await api.post('/v1/categories').set(bearer(admin)).send({ name: `Soft Cat ${uid()}` });
    const categoryId = cat.body.category.id as string;

    const prod = await api
      .post('/v1/products')
      .set(bearer(admin))
      .send({ name: `Soft Prod ${uid()}`, basePrice: 8000, categoryId });
    const productId = prod.body.product.id as string;

    // Delete the product first — it no longer counts as a live reference.
    await api.delete(`/v1/products/${productId}`).set(bearer(admin));

    expect((await api.delete(`/v1/categories/${categoryId}`).set(bearer(admin))).status).toBe(204);
  });

  it('bulk-delete is atomic: one in-use id refuses the whole batch', async () => {
    const admin = await login('admin');

    const free = await api.post('/v1/categories').set(bearer(admin)).send({ name: `Bulk Free ${uid()}` });
    const used = await api.post('/v1/categories').set(bearer(admin)).send({ name: `Bulk Used ${uid()}` });
    const freeId = free.body.category.id as string;
    const usedId = used.body.category.id as string;

    await api
      .post('/v1/products')
      .set(bearer(admin))
      .send({ name: `Bulk Prod ${uid()}`, basePrice: 7000, categoryId: usedId });

    const res = await api
      .post('/v1/categories/bulk-delete')
      .set(bearer(admin))
      .send({ ids: [freeId, usedId] });

    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'in_use', entity: 'product' });

    // Nothing may have been deleted — not even the free one.
    const ids = (await api.get('/v1/categories').set(bearer(admin))).body.data.map((c: any) => c.id);
    expect(ids).toContain(freeId);
    expect(ids).toContain(usedId);
  });
});
