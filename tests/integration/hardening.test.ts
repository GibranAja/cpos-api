import { describe, it, expect, beforeAll } from 'vitest';
import { api, login, bearer, uid } from '../helpers';

let t: string;
beforeAll(async () => {
  t = await login('admin');
});

async function makeProduct(over: any = {}) {
  const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'HP-' + uid(), basePrice: 10000, ...over });
  return res.body.product;
}

describe('hardening — duplicate detection', () => {
  it('rejects duplicate product name (case-insensitive) → 409', async () => {
    const name = 'Dup-' + uid();
    await api.post('/v1/products').set(bearer(t)).send({ name, basePrice: 1000 });
    const res = await api.post('/v1/products').set(bearer(t)).send({ name: name.toUpperCase(), basePrice: 1000 });
    expect(res.status).toBe(409);
    expect(res.body.error.details.field).toBe('name');
  });

  it('rejects price <= 0 → 400', async () => {
    const res = await api.post('/v1/products').set(bearer(t)).send({ name: 'Z-' + uid(), basePrice: 0 });
    expect(res.status).toBe(400);
  });
});

describe('hardening — optimistic locking', () => {
  it('stale version on update → 409', async () => {
    const p = await makeProduct();
    expect(p.version).toBe(0);
    const res = await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ basePrice: 12000, version: 5 });
    expect(res.status).toBe(409);
    expect(res.body.error.details.expectedVersion).toBe(0);
  });

  it('correct version → 200 and version increments', async () => {
    const p = await makeProduct();
    const res = await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ basePrice: 12000, version: 0 });
    expect(res.status).toBe(200);
    expect(res.body.product.version).toBe(1);
  });

  it('update without version still works (no lock enforced)', async () => {
    const p = await makeProduct();
    const res = await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ sortOrder: 5 });
    expect(res.status).toBe(200);
  });

  it('ingredient stale version → 409', async () => {
    const u = await api.get('/v1/uom').set(bearer(t));
    const uomG = u.body.data.find((x: any) => x.code === 'g').id;
    const ing = (await api.post('/v1/ingredients').set(bearer(t)).send({ name: 'LI-' + uid(), uomId: uomG, currentStock: 0 })).body.ingredient;
    const res = await api.patch(`/v1/ingredients/${ing.id}`).set(bearer(t)).send({ costPerUnit: 99, version: 3 });
    expect(res.status).toBe(409);
  });
});

describe('hardening — price history', () => {
  it('records old→new on price change', async () => {
    const p = await makeProduct({ basePrice: 10000 });
    await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ basePrice: 15000 });
    await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ basePrice: 17000 });
    const res = await api.get(`/v1/products/${p.id}/price-history`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.data[0].newPrice).toBe(17000);
    expect(res.body.data[0].oldPrice).toBe(15000);
  });

  it('no history row when price unchanged', async () => {
    const p = await makeProduct({ basePrice: 10000 });
    await api.patch(`/v1/products/${p.id}`).set(bearer(t)).send({ sortOrder: 3 });
    const res = await api.get(`/v1/products/${p.id}/price-history`).set(bearer(t));
    expect(res.body.data.length).toBe(0);
  });
});

describe('hardening — soft-delete + restore', () => {
  it('deleted product disappears from list, restore brings it back', async () => {
    const p = await makeProduct();
    await api.delete(`/v1/products/${p.id}`).set(bearer(t));
    const list1 = await api.get('/v1/products').set(bearer(t));
    expect(list1.body.data.some((x: any) => x.id === p.id)).toBe(false);
    const restore = await api.post(`/v1/products/${p.id}/restore`).set(bearer(t));
    expect(restore.status).toBe(200);
    const list2 = await api.get('/v1/products').set(bearer(t));
    expect(list2.body.data.some((x: any) => x.id === p.id)).toBe(true);
  });

  it('restoring a non-deleted product → 400', async () => {
    const p = await makeProduct();
    const res = await api.post(`/v1/products/${p.id}/restore`).set(bearer(t));
    expect(res.status).toBe(400);
  });

  it('restore unknown product → 404', async () => {
    const res = await api.post('/v1/products/019f0000-0000-7000-8000-0000000000dd/restore').set(bearer(t));
    expect(res.status).toBe(404);
  });
});

describe('hardening — bulk import with dry-run', () => {
  it('dry-run returns a preview and does NOT create', async () => {
    const name = 'Imp-' + uid();
    const res = await api.post('/v1/products/import?dryRun=true').set(bearer(t)).send({ rows: [{ name, basePrice: 9000 }] });
    expect(res.status).toBe(200);
    expect(res.body.summary.toCreate).toBe(1);
    expect(res.body.summary.dryRun).toBe(true);
    const list = await api.get('/v1/products').set(bearer(t));
    expect(list.body.data.some((x: any) => x.name === name)).toBe(false);
  });

  it('dry-run reports row errors (bad price, unknown category, in-file dup)', async () => {
    const res = await api.post('/v1/products/import?dryRun=true').set(bearer(t)).send({
      rows: [
        { name: 'A-' + uid(), basePrice: -1 },
        { name: 'B-' + uid(), basePrice: 100, categoryName: 'Nonexistent' },
        { name: 'same', basePrice: 100 },
        { name: 'same', basePrice: 200 },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.errors.length).toBe(3);
  });

  it('commit (dryRun=false) with no errors creates the products', async () => {
    const n1 = 'C-' + uid();
    const n2 = 'C-' + uid();
    const res = await api.post('/v1/products/import?dryRun=false').set(bearer(t)).send({ rows: [{ name: n1, basePrice: 8000 }, { name: n2, basePrice: 9000 }] });
    expect(res.status).toBe(201);
    expect(res.body.summary.created).toBe(2);
    const list = await api.get('/v1/products').set(bearer(t));
    expect(list.body.data.some((x: any) => x.name === n1)).toBe(true);
  });

  it('commit with errors is blocked (all-or-nothing) → 422', async () => {
    const res = await api.post('/v1/products/import?dryRun=false').set(bearer(t)).send({ rows: [{ name: 'OK-' + uid(), basePrice: 100 }, { name: 'Bad', basePrice: 0 }] });
    expect(res.status).toBe(422);
  });
});

describe('hardening — audit log + metrics', () => {
  it('mutations are recorded in the audit log', async () => {
    const p = await makeProduct();
    const res = await api.get(`/v1/audit-logs?entity=product&entityId=${p.id}`).set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.data.some((a: any) => a.action === 'create')).toBe(true);
  });

  it('audit log can filter by action', async () => {
    const res = await api.get('/v1/audit-logs?action=create&limit=5').set(bearer(t));
    expect(res.status).toBe(200);
    expect(res.body.data.every((a: any) => a.action === 'create')).toBe(true);
  });

  it('metrics endpoint exposes counters + latency percentiles', async () => {
    const res = await api.get('/v1/metrics');
    expect(res.status).toBe(200);
    expect(res.body.totalRequests).toBeGreaterThan(0);
    expect(res.body.latencyMs).toHaveProperty('p95');
    expect(res.body.eventLoopDelayMs).toHaveProperty('mean');
  });
});
