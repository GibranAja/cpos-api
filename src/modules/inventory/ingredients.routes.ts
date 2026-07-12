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

export const ingredientsRouter = Router();
ingredientsRouter.use(authenticate);

const manage = requireRole('admin', 'manager');

const CreateBody = z.object({
  name: z.string().min(1),
  uomId: z.string().min(1),
  currentStock: z.number().nonnegative().default(0),
  reorderLevel: z.number().nonnegative().default(0),
  costPerUnit: z.number().int().nonnegative().default(0),
  supplierId: z.string().nullable().optional(),
  isActive: z.boolean().default(true),
});

// currentStock is NOT directly editable here — it changes only via ledger
// (purchases / adjustments / sales) to keep the audit trail intact.
const UpdateBody = CreateBody.omit({ currentStock: true }).partial().extend({ version: z.number().int().optional() });

const include = { uom: true, supplier: true } as const;

ingredientsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.ingredient.findMany({
      where: { outletId, deletedAt: null },
      include,
      orderBy: { name: 'asc' },
    });
    res.json({ data });
  }),
);

// GET /v1/ingredients/trashed — must precede '/:id'.
ingredientsRouter.get(
  '/trashed',
  manage,
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.ingredient.findMany({
      where: { outletId, deletedAt: { not: null } },
      include,
      orderBy: { deletedAt: 'desc' },
    });
    res.json({ data });
  }),
);

ingredientsRouter.get(
  '/:id',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const ingredient = await prisma.ingredient.findFirst({
      where: { id: req.params.id, outletId, deletedAt: null },
      include,
    });
    if (!ingredient) throw errors.notFound('Ingredient not found');
    res.json({ ingredient });
  }),
);

// DELETE /v1/ingredients/:id/force — destroy a trashed ingredient for good.
ingredientsRouter.delete(
  '/:id/force',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.ingredient.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Ingredient not found');
    if (!current.deletedAt) throw errors.badRequest('Ingredient must be deleted before it can be destroyed');
    await prisma.ingredient.delete({ where: { id: current.id } });
    await audit({ actorUserId: actorId, action: 'force_delete', entity: 'ingredient', entityId: current.id });
    res.status(204).end();
  }),
);

ingredientsRouter.post(
  '/',
  manage,
  validate({ body: CreateBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof CreateBody>;
    const dup = await prisma.ingredient.findFirst({
      where: { outletId, deletedAt: null, name: { equals: body.name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (dup) throw errors.conflict('An ingredient with this name already exists', { field: 'name' });
    const ingredient = await prisma.ingredient.create({
      data: {
        id: newId(),
        outletId,
        name: body.name,
        uomId: body.uomId,
        currentStock: body.currentStock,
        reorderLevel: body.reorderLevel,
        costPerUnit: body.costPerUnit,
        supplierId: body.supplierId ?? null,
        isActive: body.isActive,
      },
      include,
    });
    await audit({ actorUserId: actorId, action: 'create', entity: 'ingredient', entityId: ingredient.id, diff: body });
    res.status(201).json({ ingredient });
  }),
);

ingredientsRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: UpdateBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { version, ...data } = req.body as z.infer<typeof UpdateBody>;
    const current = await prisma.ingredient.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Ingredient not found');
    if (version != null && version !== current.version) {
      throw errors.conflict('Ingredient was modified by someone else', { expectedVersion: current.version, yourVersion: version });
    }
    if (data.name && data.name.toLowerCase() !== current.name.toLowerCase()) {
      const dup = await prisma.ingredient.findFirst({
        where: { outletId, deletedAt: null, name: { equals: data.name, mode: 'insensitive' }, id: { not: current.id } },
        select: { id: true },
      });
      if (dup) throw errors.conflict('An ingredient with this name already exists', { field: 'name' });
    }
    const ingredient = await prisma.ingredient.update({
      where: { id: current.id },
      data: { ...data, version: { increment: 1 } },
      include,
    });
    await audit({ actorUserId: actorId, action: 'update', entity: 'ingredient', entityId: ingredient.id, diff: req.body });
    res.json({ ingredient });
  }),
);

ingredientsRouter.delete(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.ingredient.findFirst({ where: { id: req.params.id, outletId, deletedAt: null } });
    if (!current) throw errors.notFound('Ingredient not found');
    await prisma.ingredient.update({ where: { id: current.id }, data: { deletedAt: new Date(), isActive: false } });
    await audit({ actorUserId: actorId, action: 'delete', entity: 'ingredient', entityId: current.id });
    res.status(204).end();
  }),
);

// POST /v1/ingredients/bulk-delete — soft-delete many (FEAT-API-1).
ingredientsRouter.post(
  '/bulk-delete',
  manage,
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.ingredient.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    });
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'ingredient', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);

ingredientsRouter.post(
  '/:id/restore',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.ingredient.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Ingredient not found');
    if (!current.deletedAt) throw errors.badRequest('Ingredient is not deleted');
    const ingredient = await prisma.ingredient.update({ where: { id: current.id }, data: { deletedAt: null, isActive: true }, include });
    await audit({ actorUserId: actorId, action: 'restore', entity: 'ingredient', entityId: ingredient.id });
    res.json({ ingredient });
  }),
);
