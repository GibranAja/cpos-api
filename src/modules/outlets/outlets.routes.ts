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
import { assertOutletIsEmpty } from '../../lib/relations';

export const outletsRouter = Router();
outletsRouter.use(authenticate);

const OutletBody = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
  timezone: z.string().default('Asia/Jakarta'),
  isActive: z.boolean().default(true),
});

// GET /v1/outlets  (any authenticated user; sees own outlet + siblings for admin)
outletsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const outlets = await prisma.outlet.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
    });
    res.json({ data: outlets });
  }),
);

// GET /v1/outlets/trashed — must precede '/:id'.
outletsRouter.get(
  '/trashed',
  requireRole('admin'),
  asyncHandler(async (_req, res) => {
    const data = await prisma.outlet.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
    });
    res.json({ data });
  }),
);

outletsRouter.get(
  '/:id',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const outlet = await prisma.outlet.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: { storeProfile: true },
    });
    if (!outlet) throw errors.notFound('Outlet not found');
    res.json({ outlet });
  }),
);

// POST /v1/outlets/:id/restore — previously missing.
outletsRouter.post(
  '/:id/restore',
  requireRole('admin'),
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const current = await prisma.outlet.findUnique({ where: { id: req.params.id } });
    if (!current) throw errors.notFound('Outlet not found');
    if (!current.deletedAt) throw errors.badRequest('Outlet is not deleted');
    const outlet = await prisma.outlet.update({ where: { id: current.id }, data: { deletedAt: null } });
    await audit({ actorUserId: actor.id, action: 'restore', entity: 'outlet', entityId: outlet.id });
    res.json({ outlet });
  }),
);

// DELETE /v1/outlets/:id/force — only an outlet that owns nothing at all can go.
// Every catalog/inventory/sales row Restricts on outletId, so anything else
// would fail at the database; refuse it with a clear message instead.
outletsRouter.delete(
  '/:id/force',
  requireRole('admin'),
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    if (actor.outletId === req.params.id) throw errors.badRequest('Cannot destroy your own outlet');

    const current = await prisma.outlet.findUnique({ where: { id: req.params.id } });
    if (!current) throw errors.notFound('Outlet not found');
    if (!current.deletedAt) throw errors.badRequest('Outlet must be deleted before it can be destroyed');

    await assertOutletIsEmpty(current.id);

    await prisma.outlet.delete({ where: { id: current.id } });
    await audit({ actorUserId: actor.id, action: 'force_delete', entity: 'outlet', entityId: current.id });
    res.status(204).end();
  }),
);

// admin-only writes
outletsRouter.post(
  '/',
  requireRole('admin'),
  validate({ body: OutletBody }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const data = req.body as z.infer<typeof OutletBody>;
    const outlet = await prisma.outlet.create({ data: { id: newId(), ...data } });
    await audit({ actorUserId: actor.id, action: 'create', entity: 'outlet', entityId: outlet.id, diff: data });
    res.status(201).json({ outlet });
  }),
);

outletsRouter.patch(
  '/:id',
  requireRole('admin'),
  validate({ params: z.object({ id: z.string() }), body: OutletBody.partial() }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const outlet = await prisma.outlet.update({
      where: { id: req.params.id },
      data: req.body as Partial<z.infer<typeof OutletBody>>,
    });
    await audit({ actorUserId: actor.id, action: 'update', entity: 'outlet', entityId: outlet.id, diff: req.body });
    res.json({ outlet });
  }),
);

outletsRouter.delete(
  '/:id',
  requireRole('admin'),
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    await prisma.outlet.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await audit({ actorUserId: actor.id, action: 'delete', entity: 'outlet', entityId: req.params.id });
    res.status(204).end();
  }),
);

// POST /v1/outlets/bulk-delete — soft-delete many (FEAT-API-1, admin only).
outletsRouter.post(
  '/bulk-delete',
  requireRole('admin'),
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.outlet.updateMany({
      where: { id: { in: ids }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await audit({ actorUserId: actor.id, action: 'bulk_delete', entity: 'outlet', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);
