import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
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
    const { id: actorId } = requireUser(req);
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
    const { id: actorId } = requireUser(req);
    await prisma.supplier.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
    await audit({ actorUserId: actorId, action: 'delete', entity: 'supplier', entityId: req.params.id });
    res.status(204).end();
  }),
);
