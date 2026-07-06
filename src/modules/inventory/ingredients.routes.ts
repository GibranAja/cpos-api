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
const UpdateBody = CreateBody.omit({ currentStock: true }).partial();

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

ingredientsRouter.post(
  '/',
  manage,
  validate({ body: CreateBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const body = req.body as z.infer<typeof CreateBody>;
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
    const { id: actorId } = requireUser(req);
    const ingredient = await prisma.ingredient.update({
      where: { id: req.params.id },
      data: req.body as z.infer<typeof UpdateBody>,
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
    const { id: actorId } = requireUser(req);
    await prisma.ingredient.update({ where: { id: req.params.id }, data: { deletedAt: new Date(), isActive: false } });
    await audit({ actorUserId: actorId, action: 'delete', entity: 'ingredient', entityId: req.params.id });
    res.status(204).end();
  }),
);
