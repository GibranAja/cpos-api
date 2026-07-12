import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
import { errors, AppError } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { invalidateCatalog } from '../catalog/catalog.cache';
import { singleImage } from '../../middleware/upload';
import { isCloudinaryConfigured, uploadImage, deleteImage } from '../../lib/cloudinary';
import { assertProductNeverSold } from '../../lib/relations';

export const productsRouter = Router();
productsRouter.use(authenticate);

const ProductBody = z.object({
  categoryId: z.string().nullable().optional(),
  name: z.string().min(1),
  basePrice: z.number().int().positive(),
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

// GET /v1/products/trashed — the soft-deleted ones, for the dashboard's Trash page.
// MUST be declared before '/:id', or Express matches "trashed" as an id.
productsRouter.get(
  '/trashed',
  manage,
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.product.findMany({
      where: { outletId, deletedAt: { not: null } },
      include: productInclude,
      orderBy: { deletedAt: 'desc' },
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
    await invalidateCatalog(outletId);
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
    await invalidateCatalog(outletId);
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

// POST /v1/products/:id/image — multipart upload (field `file`) → Cloudinary.
// Only the URL + public_id land in Postgres; the bytes live on the CDN.
productsRouter.post(
  '/:id/image',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  singleImage,
  asyncHandler(async (req, res) => {
    if (!isCloudinaryConfigured()) {
      throw new AppError(503, 'IMAGE_UPLOAD_DISABLED', 'Image storage is not configured');
    }
    const { outletId, id: actorId } = requireUser(req);
    if (!req.file) throw errors.badRequest('No image file provided (form field "file")');

    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Product not found');

    const uploaded = await uploadImage(req.file.buffer, 'products');
    const product = await prisma.product.update({
      where: { id: current.id },
      data: { imageUrl: uploaded.url, imagePublicId: uploaded.publicId, version: { increment: 1 } },
    });
    // Replace: drop the previous asset so orphans don't accrue on the CDN.
    if (current.imagePublicId && current.imagePublicId !== uploaded.publicId) {
      await deleteImage(current.imagePublicId);
    }
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'product', entityId: product.id, diff: { imageUrl: uploaded.url } });
    res.status(201).json({ product, image: uploaded });
  }),
);

// DELETE /v1/products/:id/image — remove the product image (CDN asset + DB fields).
productsRouter.delete(
  '/:id/image',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Product not found');
    if (current.imagePublicId) await deleteImage(current.imagePublicId);
    const product = await prisma.product.update({
      where: { id: current.id },
      data: { imageUrl: null, imagePublicId: null, version: { increment: 1 } },
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'product', entityId: product.id, diff: { imageUrl: null } });
    res.json({ product });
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
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'product', entityId: current.id });
    res.status(204).end();
  }),
);

// POST /v1/products/bulk-delete — soft-delete many (dashboard bulk action, FEAT-API-1).
productsRouter.post(
  '/bulk-delete',
  manage,
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.product.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count > 0) await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'product', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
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
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'restore', entity: 'product', entityId: product.id });
    res.json({ product });
  }),
);

// DELETE /v1/products/:id/force — destroy a trashed product for good.
// Only reachable from the trash, refuses anything that has been sold, and takes
// the Cloudinary asset with it so no orphan is left on the CDN.
productsRouter.delete(
  '/:id/force',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.product.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Product not found');
    if (!current.deletedAt) throw errors.badRequest('Product must be deleted before it can be destroyed');

    await assertProductNeverSold(current.id);

    if (current.imagePublicId && isCloudinaryConfigured()) {
      await deleteImage(current.imagePublicId);
    }

    await prisma.product.delete({ where: { id: current.id } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'force_delete', entity: 'product', entityId: current.id });
    res.status(204).end();
  }),
);

// POST /v1/products/import?dryRun=true — bulk import with validation preview (§12).
// Body: { rows: [{ name, basePrice, categoryName?, sku?, imageUrl? }] }
const ImportRow = z.object({
  name: z.string().min(1),
  basePrice: z.number().int().positive(),
  categoryName: z.string().optional(),
  sku: z.string().optional(),
  imageUrl: z.string().url().optional(),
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
            imageUrl: r.imageUrl,
            categoryId: r.categoryName ? catByName.get(r.categoryName.toLowerCase())! : null,
          },
        }),
      ),
    );
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'import', entity: 'product', diff: summary });
    res.status(201).json({ summary: { ...summary, created: toCreate.length }, errors: [] });
  }),
);
