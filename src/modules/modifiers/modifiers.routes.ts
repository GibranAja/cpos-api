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
import { assertModifierGroupsUnused } from '../../lib/relations';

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

// GET /v1/modifier-groups/trashed — must precede any '/:id' route.
modifierGroupsRouter.get(
  '/trashed',
  manage,
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.modifierGroup.findMany({
      where: { outletId, deletedAt: { not: null } },
      include: { modifiers: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } } },
      orderBy: { deletedAt: 'desc' },
    });
    res.json({ data });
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
    await assertModifierGroupsUnused(outletId, [owned.id]);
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
    // All-or-nothing: one group still attached to a product refuses the batch.
    await assertModifierGroupsUnused(outletId, ids);
    const { count } = await prisma.modifierGroup.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count > 0) await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'modifier_group', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);

// POST /v1/modifier-groups/:id/restore — previously missing, so a deleted group
// was unrecoverable through the API.
modifierGroupsRouter.post(
  '/:id/restore',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.modifierGroup.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Modifier group not found');
    if (!current.deletedAt) throw errors.badRequest('Modifier group is not deleted');
    const group = await prisma.modifierGroup.update({ where: { id: current.id }, data: { deletedAt: null } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'restore', entity: 'modifier_group', entityId: group.id });
    res.json({ group });
  }),
);

// DELETE /v1/modifier-groups/:id/force — destroy a trashed group for good.
modifierGroupsRouter.delete(
  '/:id/force',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const current = await prisma.modifierGroup.findFirst({ where: { id: req.params.id, outletId } });
    if (!current) throw errors.notFound('Modifier group not found');
    if (!current.deletedAt) throw errors.badRequest('Modifier group must be deleted before it can be destroyed');
    await assertModifierGroupsUnused(outletId, [current.id]);
    // Modifiers and pivot rows cascade from the group (see schema.prisma).
    await prisma.modifierGroup.delete({ where: { id: current.id } });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'force_delete', entity: 'modifier_group', entityId: current.id });
    res.status(204).end();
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
