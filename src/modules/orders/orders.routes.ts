import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { buildPage, PaginationQuery } from '../../lib/pagination';
import { createOrder } from './orders.service';
import { reverseSale } from '../inventory/stock.service';

export const ordersRouter = Router();
ordersRouter.use(authenticate);

const OrderItemBody = z.object({
  productId: z.string().min(1),
  modifierIds: z.array(z.string()).default([]),
  qty: z.number().int().positive(),
});

const CreateOrderBody = z.object({
  clientId: z.string().uuid().optional(), // falls back to Idempotency-Key header
  paymentMethod: z.enum(['tunai', 'qris']),
  items: z.array(OrderItemBody).min(1),
  cashReceived: z.number().int().min(0).optional(),
  note: z.string().optional(),
  shiftId: z.string().optional(),
  createdAt: z.string().datetime().optional(),
});

// POST /v1/orders — idempotent, server computes money.
ordersRouter.post(
  '/',
  validate({ body: CreateOrderBody }),
  asyncHandler(async (req, res) => {
    const { id: userId, outletId } = requireUser(req);
    const body = req.body as z.infer<typeof CreateOrderBody>;

    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) ?? body.clientId;
    if (!idempotencyKey) {
      throw errors.badRequest('Missing Idempotency-Key header or clientId');
    }

    const { order, duplicate, warnings } = await createOrder(prisma, {
      outletId,
      userId,
      clientId: idempotencyKey,
      paymentMethod: body.paymentMethod,
      items: body.items,
      cashReceived: body.cashReceived,
      note: body.note,
      shiftId: body.shiftId ?? null,
      createdAt: body.createdAt ? new Date(body.createdAt) : undefined,
    });

    if (!duplicate) {
      await audit({ actorUserId: userId, action: 'create', entity: 'order', entityId: (order as { id: string }).id });
    }
    res.status(duplicate ? 200 : 201).json({ order, duplicate, warnings });
  }),
);

// POST /v1/orders/sync — batch outbox flush (Phase 4 full delta; basic dedupe now).
const SyncBody = z.object({ orders: z.array(CreateOrderBody).min(1) });
ordersRouter.post(
  '/sync',
  validate({ body: SyncBody }),
  asyncHandler(async (req, res) => {
    const { id: userId, outletId } = requireUser(req);
    const { orders } = req.body as z.infer<typeof SyncBody>;
    const results = [];
    for (const o of orders) {
      const clientId = o.clientId;
      if (!clientId) {
        results.push({ clientId: null, status: 'rejected', error: { code: 'BAD_REQUEST', message: 'clientId required for sync' } });
        continue;
      }
      try {
        const { order, duplicate, warnings } = await createOrder(prisma, {
          outletId,
          userId,
          clientId,
          paymentMethod: o.paymentMethod,
          items: o.items,
          cashReceived: o.cashReceived,
          note: o.note,
          shiftId: o.shiftId ?? null,
          createdAt: o.createdAt ? new Date(o.createdAt) : undefined,
        });
        results.push({ clientId, status: duplicate ? 'duplicate' : 'created', order, warnings });
      } catch (err) {
        const e = err as { code?: string; message?: string; details?: unknown };
        results.push({ clientId, status: 'rejected', error: { code: e.code ?? 'INTERNAL', message: e.message, details: e.details } });
      }
    }
    res.json({ results });
  }),
);

// GET /v1/orders?date=&cursor=&limit=
const ListQuery = PaginationQuery.extend({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
    .optional(), // outlet-local calendar day
  paymentMethod: z.enum(['tunai', 'qris']).optional(),
});
ordersRouter.get(
  '/',
  validate({ query: ListQuery }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { limit, cursor, date, paymentMethod } = req.query as unknown as z.infer<typeof ListQuery>;

    let dateFilter: { gte: Date; lt: Date } | undefined;
    if (date) {
      // `date` is the outlet-LOCAL calendar day (Asia/Jakarta, UTC+7). Bucketing
      // by UTC midnight (`T00:00:00.000Z`) shifted the window 7h and made early/
      // late transactions vanish from "today" (BUGFIX_PRD §BUG-API-2). Anchor to
      // the outlet offset so the window matches what the cashier sees.
      const start = new Date(`${date}T00:00:00.000+07:00`);
      if (Number.isNaN(start.getTime())) throw errors.badRequest('Invalid date; expected YYYY-MM-DD');
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      dateFilter = { gte: start, lt: end };
    }

    const rows = await prisma.order.findMany({
      where: { outletId, ...(dateFilter ? { createdAt: dateFilter } : {}), ...(paymentMethod ? { paymentMethod } : {}) },
      include: { items: true },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json(buildPage(rows, limit));
  }),
);

// GET /v1/orders/:id
ordersRouter.get(
  '/:id',
  validate({ params: z.object({ id: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, outletId },
      include: { items: true },
    });
    if (!order) throw errors.notFound('Order not found');
    res.json({ order });
  }),
);

// POST /v1/orders/:id/void  (manager/admin)
ordersRouter.post(
  '/:id/void',
  requireRole('admin', 'manager'),
  validate({ params: z.object({ id: z.string() }), body: z.object({ reason: z.string().min(1) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const existing = await prisma.order.findFirst({ where: { id: req.params.id, outletId } });
    if (!existing) throw errors.notFound('Order not found');
    if (existing.status === 'void') throw errors.conflict('Order already voided');

    const { reason } = req.body as { reason: string };
    const order = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: existing.id },
        data: { status: 'void', voidReason: reason },
        include: { items: true },
      });
      // Return the deducted ingredients to stock (writes reversing ledger rows).
      await reverseSale(tx, outletId, updated.id, actorId);
      return updated;
    });
    await audit({ actorUserId: actorId, action: 'void', entity: 'order', entityId: order.id, diff: { reason } });
    res.json({ order });
  }),
);
