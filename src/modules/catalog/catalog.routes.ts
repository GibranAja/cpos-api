import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { redisAvailable } from '../../lib/redis';
import { getCachedCatalog, getCatalogVersion, setCachedCatalog } from './catalog.cache';

export const catalogRouter = Router();
catalogRouter.use(authenticate);

const CatalogQuery = z.object({
  updatedSince: z.string().datetime().optional(),
  fields: z.string().optional(),
});

/**
 * GET /v1/catalog — mobile-optimised aggregate. Returns store profile, categories,
 * products (base_price + modifierGroups[].modifiers[]), payment methods, serverTime,
 * version. Strong ETag; honours If-None-Match → 304. `updatedSince` enables delta-sync.
 */
catalogRouter.get(
  '/',
  validate({ query: CatalogQuery }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { updatedSince } = req.query as z.infer<typeof CatalogQuery>;
    const since = updatedSince ? new Date(updatedSince) : undefined;
    const version = await getCatalogVersion(outletId);

    // Serve from the shared (Redis) cache only for the full (non-delta) view.
    // With Redis down we skip the cache entirely and rebuild from the DB so we
    // never serve a stale per-process copy across cluster workers.
    if (!since && redisAvailable()) {
      const cached = await getCachedCatalog(outletId);
      if (cached && cached.version === version) {
        if (req.headers['if-none-match'] === cached.etag) {
          res.status(304).end();
          return;
        }
        res.setHeader('ETag', cached.etag);
        res.json(cached.payload);
        return;
      }
    }

    const [storeProfile, categories, products, paymentMethods] = await Promise.all([
      prisma.storeProfile.findUnique({ where: { outletId } }),
      prisma.category.findMany({
        where: { outletId, deletedAt: null, isActive: true, ...(since ? { updatedAt: { gt: since } } : {}) },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.product.findMany({
        where: { outletId, deletedAt: null, isActive: true, ...(since ? { updatedAt: { gt: since } } : {}) },
        include: { modifierGroups: { include: { group: { include: { modifiers: { where: { deletedAt: null, isActive: true }, orderBy: { sortOrder: 'asc' } } } } } } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.paymentMethod.findMany({
        where: { outletId, deletedAt: null, isEnabled: true },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);

    const payload = {
      storeProfile,
      categories: categories.map((c) => ({ id: c.id, name: c.name, sortOrder: c.sortOrder, isActive: c.isActive })),
      products: products.map((p) => ({
        id: p.id,
        categoryId: p.categoryId,
        name: p.name,
        basePrice: p.basePrice,
        imageUrl: p.imageUrl,
        sku: p.sku,
        sortOrder: p.sortOrder,
        isActive: p.isActive,
        modifierGroups: p.modifierGroups
          .map((pmg) => pmg.group)
          .filter((g) => g.isActive && !g.deletedAt)
          .map((g) => ({
            id: g.id,
            name: g.name,
            selection: g.selection,
            required: g.isRequired,
            modifiers: g.modifiers.map((m) => ({
              id: m.id,
              name: m.name,
              priceDelta: m.priceDelta,
              isDefault: m.isDefault,
            })),
          })),
      })),
      paymentMethods: paymentMethods.map((m) => ({ id: m.id, code: m.code, label: m.label, config: m.config })),
      serverTime: new Date().toISOString(),
      version,
    };

    // Hash everything EXCEPT the volatile serverTime so the ETag is deterministic
    // across requests even when the cache is bypassed (Redis down) — otherwise
    // If-None-Match would never match and 304s would break (BUGFIX_PRD §BUG-API-1).
    const etag = `"cat-${version}-${createHash('sha1')
      .update(JSON.stringify({ ...payload, serverTime: undefined }))
      .digest('hex')
      .slice(0, 16)}"`;

    if (!since && redisAvailable()) {
      await setCachedCatalog(outletId, { version, etag, payload, builtAt: Date.now() });
    }

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('ETag', etag);
    res.json(payload);
  }),
);
