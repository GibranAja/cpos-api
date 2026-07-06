import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { buildPage, PaginationQuery } from '../../lib/pagination';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

// ---------- Stock movement ledger (read-only) ----------
export const stockMovementsRouter = Router();
stockMovementsRouter.use(authenticate);

const MovementQuery = PaginationQuery.extend({
  ingredientId: z.string().optional(),
  type: z.enum(['purchase', 'sale', 'adjustment', 'waste']).optional(),
});

stockMovementsRouter.get(
  '/',
  validate({ query: MovementQuery }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { limit, cursor, ingredientId, type } = req.query as unknown as z.infer<typeof MovementQuery>;
    const rows = await prisma.stockMovement.findMany({
      where: { outletId, ...(ingredientId ? { ingredientId } : {}), ...(type ? { type } : {}) },
      include: { ingredient: { select: { name: true } } },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json(buildPage(rows, limit));
  }),
);

// ---------- Inventory summary + low-stock ----------
export const inventoryRouter = Router();
inventoryRouter.use(authenticate);

// GET /v1/inventory/summary — stock on hand + valuation (Σ currentStock × costPerUnit).
inventoryRouter.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const ingredients = await prisma.ingredient.findMany({
      where: { outletId, deletedAt: null },
      include: { uom: { select: { code: true } } },
      orderBy: { name: 'asc' },
    });

    let valuation = 0;
    let lowStockCount = 0;
    const items = ingredients.map((i) => {
      const stock = D(i.currentStock);
      const lineValue = Math.round(stock.mul(i.costPerUnit).toNumber());
      valuation += lineValue;
      const low = stock.lessThanOrEqualTo(D(i.reorderLevel));
      if (low) lowStockCount += 1;
      return {
        id: i.id,
        name: i.name,
        uom: i.uom.code,
        currentStock: stock.toString(),
        reorderLevel: D(i.reorderLevel).toString(),
        costPerUnit: i.costPerUnit,
        lineValue,
        isLow: low,
      };
    });

    res.json({
      outletId,
      ingredientCount: items.length,
      lowStockCount,
      valuation, // integer rupiah
      items,
    });
  }),
);

// GET /v1/inventory/low-stock — ingredients at or below reorder level.
inventoryRouter.get(
  '/low-stock',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const ingredients = await prisma.ingredient.findMany({
      where: { outletId, deletedAt: null, isActive: true },
      include: { uom: { select: { code: true } } },
      orderBy: { name: 'asc' },
    });
    const data = ingredients
      .filter((i) => D(i.currentStock).lessThanOrEqualTo(D(i.reorderLevel)))
      .map((i) => ({
        id: i.id,
        name: i.name,
        uom: i.uom.code,
        currentStock: D(i.currentStock).toString(),
        reorderLevel: D(i.reorderLevel).toString(),
      }));
    res.json({ data });
  }),
);
