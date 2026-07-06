import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { newId } from '../../lib/id';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';

export const uomRouter = Router();
uomRouter.use(authenticate);

const manage = requireRole('admin', 'manager');
const Body = z.object({ code: z.string().min(1), name: z.string().min(1) });

// UoM is global (not outlet-scoped) per §8.
uomRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const data = await prisma.uom.findMany({ orderBy: { code: 'asc' } });
    res.json({ data });
  }),
);

uomRouter.post(
  '/',
  manage,
  validate({ body: Body }),
  asyncHandler(async (req, res) => {
    const actor = requireUser(req);
    const body = req.body as z.infer<typeof Body>;
    const uom = await prisma.uom.create({ data: { id: newId(), ...body } });
    await audit({ actorUserId: actor.id, action: 'create', entity: 'uom', entityId: uom.id, diff: body });
    res.status(201).json({ uom });
  }),
);
