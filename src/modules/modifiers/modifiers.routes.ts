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

export const modifierGroupsRouter = Router();
modifierGroupsRouter.use(authenticate);

const manage = requireRole('admin', 'manager');

const GroupBody = z.object({
  name: z.string().min(1),
  selection: z.enum(['single', 'multi']).default('single'),
  isRequired: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

const ModifierBody = z.object({
  name: z.string().min(1),
  priceDelta: z.number().int().default(0),
  isDefault: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

// GET /v1/modifier-groups
modifierGroupsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.modifierGroup.findMany({
      where: { outletId, deletedAt: null },
      include: { modifiers: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } } },
      orderBy: { sortOrder: 'asc' },
    });
    res.json({ data });
  }),
);

modifierGroupsRouter.post(
  '/',
  manage,
  validate({ body: GroupBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof GroupBody>;
    const group = await prisma.modifierGroup.create({ data: { id: newId(), outletId, ...body } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'create', entity: 'modifier_group', entityId: group.id, diff: body });
    res.status(201).json({ group });
  }),
);

modifierGroupsRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: GroupBody.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.modifierGroup.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Modifier group not found');
    const group = await prisma.modifierGroup.update({
      where: { id: req.params.id },
      data: req.body as Partial<z.infer<typeof GroupBody>>,
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'modifier_group', entityId: group.id, diff: req.body });
    res.json({ group });
  }),
);

modifierGroupsRouter.delete(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.modifierGroup.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Modifier group not found');
    await prisma.modifierGroup.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'modifier_group', entityId: req.params.id });
    res.status(204).end();
  }),
);

// POST /v1/modifier-groups/bulk-delete — soft-delete many groups (FEAT-API-1).
modifierGroupsRouter.post(
  '/bulk-delete',
  manage,
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.modifierGroup.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count > 0) await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'modifier_group', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);

// --- Modifiers nested under a group ---

modifierGroupsRouter.post(
  '/:groupId/modifiers',
  manage,
  validate({ params: z.object({ groupId: z.string() }), body: ModifierBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const group = await prisma.modifierGroup.findFirst({
      where: { id: req.params.groupId, outletId, deletedAt: null },
    });
    if (!group) throw errors.notFound('Modifier group not found');
    const body = req.body as z.infer<typeof ModifierBody>;
    const modifier = await prisma.modifier.create({ data: { id: newId(), groupId: group.id, ...body } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'create', entity: 'modifier', entityId: modifier.id, diff: body });
    res.status(201).json({ modifier });
  }),
);

modifierGroupsRouter.patch(
  '/:groupId/modifiers/:id',
  manage,
  validate({ params: z.object({ groupId: z.string(), id: z.string() }), body: ModifierBody.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.modifier.findFirst({
      where: { id: req.params.id, group: { id: req.params.groupId, outletId } },
      select: { id: true },
    });
    if (!owned) throw errors.notFound('Modifier not found');
    const modifier = await prisma.modifier.update({
      where: { id: req.params.id },
      data: req.body as Partial<z.infer<typeof ModifierBody>>,
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'modifier', entityId: modifier.id, diff: req.body });
    res.json({ modifier });
  }),
);

modifierGroupsRouter.delete(
  '/:groupId/modifiers/:id',
  manage,
  validate({ params: z.object({ groupId: z.string(), id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.modifier.findFirst({
      where: { id: req.params.id, group: { id: req.params.groupId, outletId } },
      select: { id: true },
    });
    if (!owned) throw errors.notFound('Modifier not found');
    await prisma.modifier.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'delete', entity: 'modifier', entityId: req.params.id });
    res.status(204).end();
  }),
);
