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
import { buildPage, PaginationQuery } from '../../lib/pagination';
import { applyMovement } from './stock.service';

// Manual stock corrections require a mandatory reason and are manager-approved (§4.3).
export const adjustmentsRouter = Router();
adjustmentsRouter.use(authenticate);

const manage = requireRole('admin', 'manager');

const ItemBody = z.object({
  ingredientId: z.string().min(1),
  qtyDelta: z.number(), // signed correction
  note: z.string().optional(),
});

const CreateBody = z.object({
  reason: z.string().min(1),
  items: z.array(ItemBody).min(1),
});

adjustmentsRouter.get(
  '/',
  validate({ query: PaginationQuery }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { limit, cursor } = req.query as unknown as z.infer<typeof PaginationQuery>;
    const rows = await prisma.stockAdjustment.findMany({
      where: { outletId },
      include: { items: { include: { ingredient: true } } },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json(buildPage(rows, limit));
  }),
);

// POST /v1/stock-adjustments — manager/admin only; audited; writes ledger (type=adjustment).
adjustmentsRouter.post(
  '/',
  manage,
  validate({ body: CreateBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: userId } = requireUser(req);
    const body = req.body as z.infer<typeof CreateBody>;

    const ids = body.items.map((i) => i.ingredientId);
    const found = await prisma.ingredient.findMany({ where: { id: { in: ids }, outletId, deletedAt: null }, select: { id: true } });
    if (found.length !== new Set(ids).size) throw errors.unprocessable('One or more ingredients not found for this outlet');

    const adjustment = await prisma.$transaction(async (tx) => {
      const created = await tx.stockAdjustment.create({
        data: {
          id: newId(),
          outletId,
          reason: body.reason,
          userId,
          approvedBy: userId, // actor is manager/admin → self-approved in v1
          items: {
            create: body.items.map((i) => ({ id: newId(), ingredientId: i.ingredientId, qtyDelta: i.qtyDelta, note: i.note ?? null })),
          },
        },
        include: { items: true },
      });
      for (const i of body.items) {
        await applyMovement(tx, {
          outletId,
          ingredientId: i.ingredientId,
          type: 'adjustment',
          qtyDelta: i.qtyDelta,
          refType: 'adjustment',
          refId: created.id,
          userId,
        });
      }
      return created;
    });

    await audit({ actorUserId: userId, action: 'create', entity: 'stock_adjustment', entityId: adjustment.id, diff: { reason: body.reason } });
    res.status(201).json({ adjustment });
  }),
);

// POST /v1/stock-adjustments/waste — convenience wrapper: negative deltas, type=waste.
const WasteBody = z.object({
  reason: z.string().min(1).default('waste'),
  items: z.array(z.object({ ingredientId: z.string().min(1), qty: z.number().positive(), note: z.string().optional() })).min(1),
});

adjustmentsRouter.post(
  '/waste',
  manage,
  validate({ body: WasteBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: userId } = requireUser(req);
    const body = req.body as z.infer<typeof WasteBody>;

    const ids = body.items.map((i) => i.ingredientId);
    const found = await prisma.ingredient.findMany({ where: { id: { in: ids }, outletId, deletedAt: null }, select: { id: true } });
    if (found.length !== new Set(ids).size) throw errors.unprocessable('One or more ingredients not found for this outlet');

    const adjustment = await prisma.$transaction(async (tx) => {
      const created = await tx.stockAdjustment.create({
        data: {
          id: newId(),
          outletId,
          reason: body.reason,
          userId,
          approvedBy: userId,
          items: { create: body.items.map((i) => ({ id: newId(), ingredientId: i.ingredientId, qtyDelta: -Math.abs(i.qty), note: i.note ?? null })) },
        },
        include: { items: true },
      });
      for (const i of body.items) {
        await applyMovement(tx, {
          outletId,
          ingredientId: i.ingredientId,
          type: 'waste',
          qtyDelta: -Math.abs(i.qty),
          refType: 'waste',
          refId: created.id,
          userId,
        });
      }
      return created;
    });

    await audit({ actorUserId: userId, action: 'waste', entity: 'stock_adjustment', entityId: adjustment.id, diff: { reason: body.reason } });
    res.status(201).json({ adjustment });
  }),
);
