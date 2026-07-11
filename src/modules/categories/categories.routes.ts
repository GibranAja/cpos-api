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

export const categoriesRouter = Router();
categoriesRouter.use(authenticate);

const CategoryBody = z.object({
  name: z.string().min(1),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

categoriesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.category.findMany({
      where: { outletId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    res.json({ data });
  }),
);

const manage = [requireRole('admin', 'manager')] as const;

categoriesRouter.post(
  '/',
  ...manage,
  validate({ body: CategoryBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof CategoryBody>;
    const category = await prisma.category.create({ data: { id: newId(), outletId, ...body } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'create', entity: 'category', entityId: category.id, diff: body });
    res.status(201).json({ category });
  }),
);

categoriesRouter.patch(
  '/:id',
  ...manage,
  validate({ params: z.object({ id: z.string() }), body: CategoryBody.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    // Scope by outlet: block cross-outlet edits by id (IDOR).
    const owned = await prisma.category.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Category not found');
    const category = await prisma.category.update({
      where: { id: req.params.id },
      data: req.body as Partial<z.infer<typeof CategoryBody>>,
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'category', entityId: category.id, diff: req.body });
    res.json({ category });
  }),
);

categoriesRouter.delete(
  '/:id',
  ...manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.category.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Category not found');
    await prisma.category.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'category', entityId: req.params.id });
    res.status(204).end();
  }),
);

categoriesRouter.post(
  '/bulk-delete',
  ...manage,
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.category.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count > 0) await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'category', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);

categoriesRouter.post(
  '/:id/restore',
  ...manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.category.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Category not found');
    const category = await prisma.category.update({ where: { id: req.params.id }, data: { deletedAt: null } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'restore', entity: 'category', entityId: category.id });
    res.json({ category });
  }),
);
