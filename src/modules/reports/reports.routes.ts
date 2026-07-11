import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { errors } from '../../lib/errors';
import { requireRole } from '../../middleware/rbac';
import { loadCostBook, lineCogs } from './cogs.service';
import { cached as sharedCached } from '../../lib/cache';

export const reportsRouter = Router();
// Reports are a manager/admin surface.
reportsRouter.use(authenticate, requireRole('admin', 'manager'));

// Redis-backed when available (cross-worker), else process-local. TTL 30s.
const TTL_SEC = 30;
function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  return sharedCached(`report:${key}`, TTL_SEC, fn);
}

// Reports are bucketed by the outlet-LOCAL calendar day (Asia/Jakarta, UTC+7),
// matching orders list (BUGFIX_PRD §BUG-API-2) so mobile & dashboard agree.
const OUTLET_OFFSET_MS = 7 * 60 * 60 * 1000;
/** Outlet-local (Jakarta) YYYY-MM-DD for a given instant. */
function localDayStr(d: Date): string {
  return new Date(d.getTime() + OUTLET_OFFSET_MS).toISOString().slice(0, 10);
}
/** [start, end) UTC instants spanning one outlet-local calendar day. */
function dayRange(date: string): { gte: Date; lt: Date } {
  const gte = new Date(`${date}T00:00:00.000+07:00`);
  if (Number.isNaN(gte.getTime())) throw errors.badRequest('Invalid date; expected YYYY-MM-DD');
  return { gte, lt: new Date(gte.getTime() + 86_400_000) };
}
/** Exclusive UTC end-of-today (next local midnight) as epoch ms. */
function localEndOfTodayMs(): number {
  return dayRange(todayLocal()).lt.getTime();
}
function rangeToDays(range: string): number {
  const m = /^(\d+)d$/.exec(range);
  return m ? Math.min(parseInt(m[1]!, 10), 366) : 7;
}
function todayLocal(): string {
  return localDayStr(new Date());
}

// GET /v1/reports/summary?date=YYYY-MM-DD
reportsRouter.get(
  '/summary',
  validate({ query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const date = (req.query as { date?: string }).date ?? todayLocal();
    const out = await cached(`summary:${outletId}:${date}`, async () => {
      const range = dayRange(date);
      const orders = await prisma.order.findMany({
        where: { outletId, status: 'paid', createdAt: range },
        include: { items: true },
      });
      const book = await loadCostBook(prisma, outletId);

      let grossSales = 0;
      let cogs = 0;
      const byMethod: Record<string, { count: number; total: number }> = {};
      for (const o of orders) {
        grossSales += o.total;
        byMethod[o.paymentMethod] ??= { count: 0, total: 0 };
        byMethod[o.paymentMethod]!.count += 1;
        byMethod[o.paymentMethod]!.total += o.total;
        for (const it of o.items) cogs += lineCogs(book, it);
      }
      const orderCount = orders.length;
      return {
        date,
        orderCount,
        grossSales,
        averageOrder: orderCount ? Math.round(grossSales / orderCount) : 0,
        cogs,
        grossMargin: grossSales - cogs,
        marginPct: grossSales ? Math.round(((grossSales - cogs) / grossSales) * 1000) / 10 : 0,
        byPaymentMethod: byMethod,
      };
    });
    res.json(out);
  }),
);

// GET /v1/reports/sales-timeseries?range=7d
reportsRouter.get(
  '/sales-timeseries',
  validate({ query: z.object({ range: z.string().default('7d') }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const range = (req.query as { range: string }).range;
    const days = rangeToDays(range);
    const out = await cached(`ts:${outletId}:${days}`, async () => {
      const end = localEndOfTodayMs();
      const start = new Date(end - days * 86_400_000);
      const orders = await prisma.order.findMany({
        where: { outletId, status: 'paid', createdAt: { gte: start, lt: new Date(end) } },
        select: { total: true, createdAt: true },
      });
      const buckets = new Map<string, { sales: number; orders: number }>();
      for (let i = 0; i < days; i++) {
        const d = localDayStr(new Date(start.getTime() + i * 86_400_000));
        buckets.set(d, { sales: 0, orders: 0 });
      }
      for (const o of orders) {
        const d = localDayStr(o.createdAt);
        const b = buckets.get(d);
        if (b) {
          b.sales += o.total;
          b.orders += 1;
        }
      }
      return { range: `${days}d`, series: [...buckets.entries()].map(([date, v]) => ({ date, ...v })) };
    });
    res.json(out);
  }),
);

// GET /v1/reports/top-products?range=7d&limit=10
reportsRouter.get(
  '/top-products',
  validate({ query: z.object({ range: z.string().default('7d'), limit: z.coerce.number().int().min(1).max(50).default(10) }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { range, limit } = req.query as unknown as { range: string; limit: number };
    const days = rangeToDays(range);
    const out = await cached(`top:${outletId}:${days}:${limit}`, async () => {
      const end = localEndOfTodayMs();
      const start = new Date(end - days * 86_400_000);
      const items = await prisma.orderItem.findMany({
        where: { order: { outletId, status: 'paid', createdAt: { gte: start, lt: new Date(end) } } },
        select: { productId: true, nameSnapshot: true, qty: true, lineTotal: true },
      });
      const agg = new Map<string, { name: string; qty: number; sales: number }>();
      for (const it of items) {
        const key = it.productId ?? it.nameSnapshot;
        const cur = agg.get(key) ?? { name: it.nameSnapshot, qty: 0, sales: 0 };
        cur.qty += it.qty;
        cur.sales += it.lineTotal;
        agg.set(key, cur);
      }
      const top = [...agg.entries()]
        .map(([productId, v]) => ({ productId, ...v }))
        .sort((a, b) => b.qty - a.qty)
        .slice(0, limit);
      return { range: `${days}d`, data: top };
    });
    res.json(out);
  }),
);

// GET /v1/reports/cogs-margin?range=7d
reportsRouter.get(
  '/cogs-margin',
  validate({ query: z.object({ range: z.string().default('7d') }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const days = rangeToDays((req.query as { range: string }).range);
    const out = await cached(`cogs:${outletId}:${days}`, async () => {
      const end = localEndOfTodayMs();
      const start = new Date(end - days * 86_400_000);
      const orders = await prisma.order.findMany({
        where: { outletId, status: 'paid', createdAt: { gte: start, lt: new Date(end) } },
        include: { items: true },
      });
      const book = await loadCostBook(prisma, outletId);
      let grossSales = 0;
      let cogs = 0;
      for (const o of orders) {
        grossSales += o.total;
        for (const it of o.items) cogs += lineCogs(book, it);
      }
      return {
        range: `${days}d`,
        grossSales,
        cogs,
        grossMargin: grossSales - cogs,
        marginPct: grossSales ? Math.round(((grossSales - cogs) / grossSales) * 1000) / 10 : 0,
      };
    });
    res.json(out);
  }),
);

// GET /v1/reports/export?format=csv&date=YYYY-MM-DD  → orders CSV
reportsRouter.get(
  '/export',
  validate({ query: z.object({ format: z.enum(['csv']).default('csv'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const date = (req.query as { date?: string }).date ?? todayLocal();
    const range = dayRange(date);
    const orders = await prisma.order.findMany({
      where: { outletId, createdAt: range },
      orderBy: { orderNo: 'asc' },
    });

    const header = ['orderNo', 'status', 'paymentMethod', 'subtotal', 'discount', 'total', 'cashReceived', 'changeGiven', 'createdAt'];
    const escape = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [header.join(',')];
    for (const o of orders) {
      lines.push([o.orderNo, o.status, o.paymentMethod, o.subtotal, o.discount, o.total, o.cashReceived ?? '', o.changeGiven ?? '', o.createdAt.toISOString()].map(escape).join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="orders-${date}.csv"`);
    res.send(lines.join('\n'));
  }),
);
