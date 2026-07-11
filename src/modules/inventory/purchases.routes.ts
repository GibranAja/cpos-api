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

export const purchasesRouter = Router();
purchasesRouter.use(authenticate);

const manage = requireRole('admin', 'manager');

const ItemBody = z.object({
  ingredientId: z.string().min(1),
  qty: z.number().positive(),
  unitCost: z.number().int().nonnegative(),
});

const CreateBody = z.object({
  supplierId: z.string().nullable().optional(),
  purchasedAt: z.string().datetime().optional(),
  note: z.string().optional(),
  items: z.array(ItemBody).min(1),
});

// GET /v1/purchases
purchasesRouter.get(
  '/',
  validate({ query: PaginationQuery }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { limit, cursor } = req.query as unknown as z.infer<typeof PaginationQuery>;
    const rows = await prisma.purchase.findMany({
      where: { outletId },
      include: { items: { include: { ingredient: true } }, supplier: true },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json(buildPage(rows, limit));
  }),
);

// POST /v1/purchases — restock; increases stock via ledger (type=purchase).
purchasesRouter.post(
  '/',
  manage,
  validate({ body: CreateBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: userId } = requireUser(req);
    const body = req.body as z.infer<typeof CreateBody>;

    // Validate all ingredients belong to this outlet before touching stock.
    const ids = body.items.map((i) => i.ingredientId);
    const found = await prisma.ingredient.findMany({ where: { id: { in: ids }, outletId, deletedAt: null }, select: { id: true } });
    if (found.length !== new Set(ids).size) throw errors.unprocessable('One or more ingredients not found for this outlet');

    // A supplier reference must belong to this outlet (no cross-outlet linkage).
    if (body.supplierId) {
      const supplier = await prisma.supplier.findFirst({ where: { id: body.supplierId, outletId, deletedAt: null }, select: { id: true } });
      if (!supplier) throw errors.unprocessable('Supplier not found for this outlet', { supplierId: body.supplierId });
    }

    const lineItems = body.items.map((i) => ({ ...i, lineTotal: Math.round(i.qty * i.unitCost) }));
    const total = lineItems.reduce((s, i) => s + i.lineTotal, 0);

    const purchase = await prisma.$transaction(async (tx) => {
      const created = await tx.purchase.create({
        data: {
          id: newId(),
          outletId,
          supplierId: body.supplierId ?? null,
          total,
          purchasedAt: body.purchasedAt ? new Date(body.purchasedAt) : new Date(),
          userId,
          note: body.note ?? null,
          items: {
            create: lineItems.map((i) => ({
              id: newId(),
              ingredientId: i.ingredientId,
              qty: i.qty,
              unitCost: i.unitCost,
              lineTotal: i.lineTotal,
            })),
          },
        },
        include: { items: true },
      });

      for (const i of lineItems) {
        await applyMovement(tx, {
          outletId,
          ingredientId: i.ingredientId,
          type: 'purchase',
          qtyDelta: i.qty,
          refType: 'purchase',
          refId: created.id,
          userId,
        });
      }
      return created;
    });

    await audit({ actorUserId: userId, action: 'create', entity: 'purchase', entityId: purchase.id, diff: { total } });
    res.status(201).json({ purchase });
  }),
);
