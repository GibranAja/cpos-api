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

productsRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: ProductBody.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { modifierGroupIds, ...data } = req.body as Partial<z.infer<typeof ProductBody>>;
    const product = await prisma.product.update({ where: { id: req.params.id }, data });
    if (modifierGroupIds) await linkModifierGroups(product.id, modifierGroupIds);
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'product', entityId: product.id, diff: req.body });
    const full = await prisma.product.findUnique({ where: { id: product.id }, include: productInclude });
    res.json({ product: full });
  }),
);

productsRouter.delete(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    await prisma.product.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'product', entityId: req.params.id });
    res.status(204).end();
  }),
);
