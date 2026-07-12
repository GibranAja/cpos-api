import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { hashSecret } from '../../lib/password';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { assertUserHasNoHistory } from '../../lib/relations';

export const usersRouter = Router();
usersRouter.use(authenticate, requireRole('admin'));

const publicSelect = {
  id: true,
  outletId: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const CreateUser = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(['admin', 'manager', 'kasir']).default('kasir'),
  outletId: z.string().optional(), // defaults to actor's outlet
});

const UpdateUser = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  role: z.enum(['admin', 'manager', 'kasir']).optional(),
  isActive: z.boolean().optional(),
});

// GET /v1/users  (scoped to actor's outlet)
usersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const users = await prisma.user.findMany({
      where: { outletId, deletedAt: null },
      select: publicSelect,
      orderBy: { createdAt: 'asc' },
    });
    res.json({ data: users });
  }),
);

// GET /v1/users/trashed — must precede any '/:id' route.
usersRouter.get(
  '/trashed',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const users = await prisma.user.findMany({
      where: { outletId, deletedAt: { not: null } },
      select: publicSelect,
      orderBy: { deletedAt: 'desc' },
    });
    res.json({ data: users });
  }),
);

usersRouter.post(
  '/',
  validate({ body: CreateUser }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const body = req.body as z.infer<typeof CreateUser>;
    const passwordHash = await hashSecret(body.password);
    const user = await prisma.user.create({
      data: {
        id: newId(),
        outletId: body.outletId ?? actor.outletId,
        name: body.name,
        email: body.email,
        role: body.role,
        passwordHash,
      },
      select: publicSelect,
    });
    await audit({ actorUserId: actor.id, action: 'create', entity: 'user', entityId: user.id, diff: { email: body.email, role: body.role } });
    res.status(201).json({ user });
  }),
);

usersRouter.patch(
  '/:id',
  validate({ params: z.object({ id: z.string() }), body: UpdateUser }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: req.body as z.infer<typeof UpdateUser>,
      select: publicSelect,
    });
    await audit({ actorUserId: actor.id, action: 'update', entity: 'user', entityId: user.id, diff: req.body });
    res.json({ user });
  }),
);

// POST /v1/users/:id/reset-password
usersRouter.post(
  '/:id/reset-password',
  validate({ params: z.object({ id: z.string() }), body: z.object({ password: z.string().min(8) }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const passwordHash = await hashSecret((req.body as { password: string }).password);
    await prisma.user.update({ where: { id: req.params.id }, data: { passwordHash } });
    await audit({ actorUserId: actor.id, action: 'reset_password', entity: 'user', entityId: req.params.id });
    res.status(204).end();
  }),
);

// DELETE /v1/users/:id  (soft-delete + deactivate)
usersRouter.delete(
  '/:id',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    if (actor.id === req.params.id) throw errors.badRequest('Cannot delete your own account');
    await prisma.user.update({
      where: { id: req.params.id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await audit({ actorUserId: actor.id, action: 'delete', entity: 'user', entityId: req.params.id });
    res.status(204).end();
  }),
);

// POST /v1/users/bulk-delete — soft-delete many (FEAT-API-1). Admin is global
// (see tenancy model), so no outlet filter; the actor can never delete itself.
usersRouter.post(
  '/bulk-delete',
  validate({ body: z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const { ids } = req.body as { ids: string[] };
    const { count } = await prisma.user.updateMany({
      where: { id: { in: ids, not: actor.id }, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    });
    await audit({ actorUserId: actor.id, action: 'bulk_delete', entity: 'user', entityId: 'bulk', diff: { ids, deleted: count } });
    res.json({ deleted: count });
  }),
);

usersRouter.post(
  '/:id/restore',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { deletedAt: null, isActive: true },
      select: publicSelect,
    });
    await audit({ actorUserId: actor.id, action: 'restore', entity: 'user', entityId: user.id });
    res.json({ user });
  }),
);

// DELETE /v1/users/:id/force — destroy a trashed user for good. Refused for
// anyone who ever worked (shifts/orders/purchases/adjustments all Restrict on
// userId), so the audit trail can never be torn.
usersRouter.delete(
  '/:id/force',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    if (actor.id === req.params.id) throw errors.badRequest('Cannot delete your own account');

    const current = await prisma.user.findFirst({ where: { id: req.params.id, outletId: actor.outletId } });
    if (!current) throw errors.notFound('User not found');
    if (!current.deletedAt) throw errors.badRequest('User must be deleted before it can be destroyed');

    await assertUserHasNoHistory(current.id);

    await prisma.user.delete({ where: { id: current.id } });
    await audit({ actorUserId: actor.id, action: 'force_delete', entity: 'user', entityId: current.id });
    res.status(204).end();
  }),
);
