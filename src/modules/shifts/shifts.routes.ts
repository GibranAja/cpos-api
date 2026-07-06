import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';

export const shiftsRouter = Router();
shiftsRouter.use(authenticate);

// GET /v1/shifts/current
shiftsRouter.get(
  '/current',
  asyncHandler(async (req, res) => {
    const { id: userId, outletId } = requireUser(req);
    const shift = await prisma.shift.findFirst({
      where: { userId, outletId, status: 'open' },
      orderBy: { openedAt: 'desc' },
    });
    res.json({ shift });
  }),
);

// POST /v1/shifts/open
shiftsRouter.post(
  '/open',
  validate({ body: z.object({ openingCash: z.number().int().min(0) }) }),
  asyncHandler(async (req, res) => {
    const { id: userId, outletId } = requireUser(req);
    const existing = await prisma.shift.findFirst({ where: { userId, outletId, status: 'open' } });
    if (existing) throw errors.conflict('A shift is already open for this cashier');

    const { openingCash } = req.body as { openingCash: number };
    const shift = await prisma.shift.create({
      data: { id: newId(), outletId, userId, openingCash, status: 'open' },
    });
    res.status(201).json({ shift });
  }),
);

// POST /v1/shifts/close  → computes expected cash and variance
shiftsRouter.post(
  '/close',
  validate({ body: z.object({ closingCash: z.number().int().min(0) }) }),
  asyncHandler(async (req, res) => {
    const { id: userId, outletId } = requireUser(req);
    const shift = await prisma.shift.findFirst({ where: { userId, outletId, status: 'open' } });
    if (!shift) throw errors.notFound('No open shift to close');

    const { closingCash } = req.body as { closingCash: number };

    // expected cash = opening + cash sales during the shift
    const cashAgg = await prisma.order.aggregate({
      where: { shiftId: shift.id, status: 'paid', paymentMethod: 'tunai' },
      _sum: { total: true },
    });
    const cashSales = cashAgg._sum.total ?? 0;
    const expectedCash = shift.openingCash + cashSales;
    const variance = closingCash - expectedCash;

    const closed = await prisma.shift.update({
      where: { id: shift.id },
      data: { closingCash, expectedCash, variance, status: 'closed', closedAt: new Date() },
    });
    res.json({ shift: closed, summary: { cashSales, expectedCash, variance } });
  }),
);
