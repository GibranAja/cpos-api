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

export const paymentMethodsRouter = Router();
paymentMethodsRouter.use(authenticate);

const manage = requireRole('admin', 'manager');

const Body = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  isEnabled: z.boolean().default(true),
  config: z.record(z.unknown()).optional(),
  sortOrder: z.number().int().default(0),
});

paymentMethodsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const data = await prisma.paymentMethod.findMany({
      where: { outletId, deletedAt: null },
      orderBy: { sortOrder: 'asc' },
    });
    res.json({ data });
  }),
);

paymentMethodsRouter.post(
  '/',
  manage,
  validate({ body: Body }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof Body>;
    const method = await prisma.paymentMethod.create({
      data: { id: newId(), outletId, ...body, config: body.config as never },
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'create', entity: 'payment_method', entityId: method.id, diff: body });
    res.status(201).json({ paymentMethod: method });
  }),
);

paymentMethodsRouter.patch(
  '/:id',
  manage,
  validate({ params: z.object({ id: z.string() }), body: Body.partial() }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as Partial<z.infer<typeof Body>>;
    const owned = await prisma.paymentMethod.findFirst({ where: { id: req.params.id, outletId }, select: { id: true } });
    if (!owned) throw errors.notFound('Payment method not found');
    const method = await prisma.paymentMethod.update({
      where: { id: req.params.id },
      data: { ...body, config: body.config as never },
    });
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'payment_method', entityId: method.id, diff: body });
    res.json({ paymentMethod: method });
  }),
);
