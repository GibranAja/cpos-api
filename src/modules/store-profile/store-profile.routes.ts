import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { audit } from '../../lib/audit';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { invalidateCatalog } from '../catalog/catalog.cache';

export const storeProfileRouter = Router();
storeProfileRouter.use(authenticate);

const ProfileBody = z.object({
  displayName: z.string().min(1),
  tagline: z.string().optional(),
  address: z.string().optional(),
  qrisNmid: z.string().optional(),
  qrisImageUrl: z.string().url().optional(),
  receiptFooter: z.string().optional(),
  currency: z.string().default('IDR'),
});

// GET /v1/store-profile  → for the caller's outlet
storeProfileRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const profile = await prisma.storeProfile.findUnique({ where: { outletId } });
    if (!profile) throw errors.notFound('Store profile not set');
    res.json({ storeProfile: profile });
  }),
);

// PUT /v1/store-profile  → upsert (admin/manager)
storeProfileRouter.put(
  '/',
  requireRole('admin', 'manager'),
  validate({ body: ProfileBody }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const data = req.body as z.infer<typeof ProfileBody>;
    const profile = await prisma.storeProfile.upsert({
      where: { outletId },
      update: data,
      create: { outletId, ...data },
    });
    // storeProfile is part of the catalog payload (name/tagline/QRIS/footer), so a
    // change must bump the shared catalog version or mobile keeps the stale copy
    // until TTL (BUGFIX_PRD §BUG-API-1 audit).
    await invalidateCatalog(outletId);
    await audit({ actorUserId: actorId, action: 'update', entity: 'store_profile', entityId: outletId, diff: data });
    res.json({ storeProfile: profile });
  }),
);
