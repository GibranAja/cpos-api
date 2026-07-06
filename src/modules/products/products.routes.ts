import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { invalidateCatalog } from '../catalog/catalog.cache';

export const productsRouter = Router();
productsRouter.use(authenticate);

const ProductBody = z.object({
  categoryId: z.string().nullable().optional(),
  name: z.string().min(1),
  basePrice: z.number().int().positive(),
  tileColor: z.string().optional(),
  badge: z.string().optional(),
  imageUrl: z.string().url().optional(),
  sku: z.string().optional(),
  sellsBy: z.enum(['recipe', 'finished_good']).default('recipe'),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
  modifierGroupIds: z.array(z.string()).optional(),
});

const productInclude = {
  modifierGroups: { include: { group: { include: { modifiers: true } } } },
} as const;

const manage = requireRole('admin', 'manager');

// GET /v1/products
productsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.product.findMany({
      where: { outletId, deletedAt: null },
      include: productInclude,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    res.json({ data });
  }),
);

productsRouter.get(
  '/:id',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, outletId, deletedAt: null },
      include: productInclude,
    });
    if (!product) throw errors.notFound('Product not found');
    res.json({ product });
  }),
);

async function linkModifierGroups(productId: string, groupIds: string[]): Promise<void> {
  await prisma.productModifierGroup.deleteMany({ where: { productId } });
  if (groupIds.length) {
    await prisma.productModifierGroup.createMany({
      data: groupIds.map((modifierGroupId) => ({ productId, modifierGroupId })),
      skipDuplicates: true,
    });
  }
}

productsRouter.post(
  '/',
  manage,
  validate({ body: ProductBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { modifierGroupIds, ...data } = req.body as z.infer<typeof ProductBody>;

    // Duplicate detection: same (non-deleted) name in this outlet (§12).
    const dup = await prisma.product.findFirst({
      where: { outletId, deletedAt: null, name: { equals: data.name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (dup) throw errors.conflict('A product with this name already exists', { field: 'name' });

    const product = await prisma.product.create({
      data: { id: newId(), outletId, ...data, categoryId: data.categoryId ?? null },
    });
    if (modifierGroupIds) await linkModifierGroups(product.id, modifierGroupIds);
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'create', entity: 'product', entityId: product.id, diff: data });
    const full = await prisma.product.findUnique({ where: { id: product.id }, include: productInclude });
    res.status(201).json({ product: full });
  }),
);

// version (optional) enables optimistic concurrency control on updates.
const UpdateProduct = ProductBody.partial().extend({ version: z.number().int().optional() });

productsRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: UpdateProduct }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { modifierGroupIds, version, ...data } = req.body as z.infer<typeof UpdateProduct>;

    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Product not found');

    // Optimistic lock: reject if the client's version is stale (§12).
    if (version != null && version !== current.version) {
      throw errors.conflict('Product was modified by someone else', {
        expectedVersion: current.version,
        yourVersion: version,
      });
    }

    // Duplicate-name check when renaming.
    if (data.name && data.name.toLowerCase() !== current.name.toLowerCase()) {
      const dup = await prisma.product.findFirst({
        where: { outletId, deletedAt: null, name: { equals: data.name, mode: 'insensitive' }, id: { not: current.id } },
        select: { id: true },
      });
      if (dup) throw errors.conflict('A product with this name already exists', { field: 'name' });
    }

    const priceChanged = data.basePrice != null && data.basePrice !== current.basePrice;

    const product = await prisma.product.update({
      where: { id: current.id },
      data: { ...data, version: { increment: 1 } },
    });
    if (priceChanged) {
      await prisma.priceHistory.create({
        data: { id: newId(), productId: current.id, oldPrice: current.basePrice, newPrice: data.basePrice!, changedBy: actorId },
      });
    }
    if (modifierGroupIds) await linkModifierGroups(product.id, modifierGroupIds);
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'product', entityId: product.id, diff: req.body });
    const full = await prisma.product.findUnique({ where: { id: product.id }, include: productInclude });
    res.json({ product: full });
  }),
);

// GET /v1/products/:id/price-history
productsRouter.get(
  '/:id/price-history',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const product = await prisma.product.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!product) throw errors.notFound('Product not found');
    const data = await prisma.priceHistory.findMany({ where: { productId: product.id }, orderBy: { createdAt: 'desc' } });
    res.json({ data });
  }),
);

productsRouter.delete(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Product not found');
    await prisma.product.update({ where: { id: current.id }, data: { deletedAt: new Date() } });
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'product', entityId: current.id });
    res.status(204).end();
  }),
);

// POST /v1/products/:id/restore — soft-delete recovery (§12).
productsRouter.post(
  '/:id/restore',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Product not found');
    if (!current.deletedAt) throw errors.badRequest('Product is not deleted');
    const product = await prisma.product.update({ where: { id: current.id }, data: { deletedAt: null } });
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'restore', entity: 'product', entityId: product.id });
    res.json({ product });
  }),
);

// POST /v1/products/import?dryRun=true — bulk import with validation preview (§12).
// Body: { rows: [{ name, basePrice, categoryName?, sku?, tileColor?, badge? }] }
const ImportRow = z.object({
  name: z.string().min(1),
  basePrice: z.number().int().positive(),
  categoryName: z.string().optional(),
  sku: z.string().optional(),
  tileColor: z.string().optional(),
  badge: z.string().optional(),
});
productsRouter.post(
  '/import',
  manage,
  // NB: z.coerce.boolean('false') === true, so parse the string explicitly.
  validate({ query: z.object({ dryRun: z.enum(['true', 'false']).default('true').transform((v) => v === 'true') }), body: z.object({ rows: z.array(z.unknown()).min(1) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const dryRun = (req.query as unknown as { dryRun: boolean }).dryRun;
    const rows = (req.body as { rows: unknown[] }).rows;

    const categories = await prisma.category.findMany({ where: { outletId, deletedAt: null }, select: { id: true, name: true } });
    const catByName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]));
    const existing = await prisma.product.findMany({ where: { outletId, deletedAt: null }, select: { name: true } });
    const existingNames = new Set(existing.map((p) => p.name.toLowerCase()));

    const toCreate: z.infer<typeof ImportRow>[] = [];
    const errorsList: { row: number; message: string; details?: unknown }[] = [];
    const seen = new Set<string>();

    rows.forEach((raw, i) => {
      const parsed = ImportRow.safeParse(raw);
      if (!parsed.success) {
        errorsList.push({ row: i + 1, message: 'Invalid row', details: parsed.error.flatten().fieldErrors });
        return;
      }
      const r = parsed.data;
      const key = r.name.toLowerCase();
      if (seen.has(key)) {
        errorsList.push({ row: i + 1, message: `Duplicate name within file: ${r.name}` });
        return;
      }
      seen.add(key);
      if (existingNames.has(key)) {
        errorsList.push({ row: i + 1, message: `Product already exists: ${r.name}` });
        return;
      }
      if (r.categoryName && !catByName.has(r.categoryName.toLowerCase())) {
        errorsList.push({ row: i + 1, message: `Unknown category: ${r.categoryName}` });
        return;
      }
      toCreate.push(r);
    });

    const summary = { total: rows.length, toCreate: toCreate.length, errors: errorsList.length, dryRun };

    if (dryRun || errorsList.length > 0) {
      // Never partially commit: any error blocks the whole import (§12 dry-run preview).
      res.status(errorsList.length > 0 && !dryRun ? 422 : 200).json({ summary, errors: errorsList, preview: toCreate });
      return;
    }

    await prisma.$transaction(
      toCreate.map((r) =>
        prisma.product.create({
          data: {
            id: newId(),
            outletId,
            name: r.name,
            basePrice: r.basePrice,
            sku: r.sku,
            tileColor: r.tileColor,
            badge: r.badge,
            categoryId: r.categoryName ? catByName.get(r.categoryName.toLowerCase())! : null,
          },
        }),
      ),
    );
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'import', entity: 'product', diff: summary });
    res.status(201).json({ summary: { ...summary, created: toCreate.length }, errors: [] });
  }),
);
