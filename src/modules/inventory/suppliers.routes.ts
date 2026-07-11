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

export const suppliersRouter = Router();
suppliersRouter.use(authenticate);

const manage = requireRole('admin', 'manager');
const Body = z.object({
  name: z.string().min(1),
  contact: z.string().optional(),
  note: z.string().optional(),
});

suppliersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.supplier.findMany({
      where: { outletId, deletedAt: null },
      orderBy: { name: 'asc' },
    });
    res.json({ data });
  }),
);

suppliersRouter.post(
  '/',
  manage,
  validate({ body: Body }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof Body>;
    const supplier = await prisma.supplier.create({ data: { id: newId(), outletId, ...body } });
    await audit({ actorUserId: actorId, action: 'create', entity: 'supplier', entityId: supplier.id, diff: body });
    res.status(201).json({ supplier });
  }),
);

suppliersRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: Body.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.supplier.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Supplier not found');
    const supplier = await prisma.supplier.update({
      where: { id: req.params.id },
      data: req.body as Partial<z.infer<typeof Body>>,
    });
    await audit({ actorUserId: actorId, action: 'update', entity: 'supplier', entityId: supplier.id, diff: req.body });
    res.json({ supplier });
  }),
);

suppliersRouter.delete(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const owned = await prisma.supplier.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Supplier not found');
    await prisma.supplier.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await audit({ actorUserId: actorId, action: 'delete', entity: 'supplier', entityId: req.params.id });
    res.status(204).end();
  }),
);

// POST /v1/suppliers/bulk-delete — soft-delete many (FEAT-API-1).
suppliersRouter.post(
  '/bulk-delete',
  manage,
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.supplier.updateMany({
      where: { id: { in: ids }, outletId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await audit({ actorUserId: actorId, action: 'bulk_delete', entity: 'supplier', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);
