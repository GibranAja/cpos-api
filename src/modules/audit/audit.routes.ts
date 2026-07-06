import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { buildPage, PaginationQuery } from '../../lib/pagination';

// Audit / activity log viewer (admin) — §4.2 G.
export const auditRouter = Router();
auditRouter.use(authenticate, requireRole('admin'));

const Query = PaginationQuery.extend({
  entity: z.string().optional(),
  entityId: z.string().optional(),
  action: z.string().optional(),
  actorUserId: z.string().optional(),
});

auditRouter.get(
  '/',
  validate({ query: Query }),
  asyncHandler(async (req, res) => {
    const { limit, cursor, entity, entityId, action, actorUserId } = req.query as unknown as z.infer<typeof Query>;
    const rows = await prisma.auditLog.findMany({
      where: {
        ...(entity ? { entity } : {}),
        ...(entityId ? { entityId } : {}),
        ...(action ? { action } : {}),
        ...(actorUserId ? { actorUserId } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json(buildPage(rows, limit));
  }),
);
