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

const manage = requireRole('admin', 'manager');

/**
 * Enforce UoM consistency: a recipe line's UoM must match the ingredient's UoM
 * (prevents "30 kg matcha" vs "30 ml matcha" unit mistakes — §4.3).
 */
async function assertUomConsistency(outletId: string, ingredientId: string, uomId: string): Promise<void> {
  const ingredient = await prisma.ingredient.findFirst({
    where: { id: ingredientId, outletId, deletedAt: null },
    select: { uomId: true },
  });
  if (!ingredient) throw errors.unprocessable('Ingredient not found for this outlet', { ingredientId });
  if (ingredient.uomId !== uomId) {
    throw errors.unprocessable('Recipe UoM must match the ingredient UoM', { ingredientId, expectedUomId: ingredient.uomId });
  }
}

// ---------- Product recipes (base BOM) ----------
export const productRecipesRouter = Router();
productRecipesRouter.use(authenticate);

const ProductRecipeBody = z.object({
  ingredientId: z.string().min(1),
  qtyPerUnit: z.number().positive(),
  uomId: z.string().min(1),
});

// GET /v1/product-recipes?productId=
productRecipesRouter.get(
  '/',
  validate({ query: z.object({ productId: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { productId } = req.query as { productId: string };
    // Scope to the caller's outlet so a BOM can't be read cross-outlet by id.
    const data = await prisma.productRecipe.findMany({
      where: { productId, product: { outletId } },
      include: { ingredient: { include: { uom: true } }, uom: true },
    });
    res.json({ data });
  }),
);

// PUT /v1/product-recipes/:productId  → replace the whole BOM for a product
productRecipesRouter.put(
  '/:productId',
  manage,
  validate({ params: z.object({ productId: z.string() }), body: z.object({ lines: z.array(ProductRecipeBody) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const productId = req.params.productId as string;
    const { lines } = req.body as { lines: z.infer<typeof ProductRecipeBody>[] };

    const product = await prisma.product.findFirst({ where: { id: productId, outletId, deletedAt: null } });
    if (!product) throw errors.notFound('Product not found');

    for (const l of lines) await assertUomConsistency(outletId, l.ingredientId, l.uomId);

    await prisma.$transaction(async (tx) => {
      await tx.productRecipe.deleteMany({ where: { productId } });
      if (lines.length) {
        await tx.productRecipe.createMany({
          data: lines.map((l) => ({ id: newId(), productId, ingredientId: l.ingredientId, qtyPerUnit: l.qtyPerUnit, uomId: l.uomId })),
        });
      }
    });
    await audit({ actorUserId: actorId, action: 'replace', entity: 'product_recipe', entityId: productId, diff: { lines } });

    const data = await prisma.productRecipe.findMany({ where: { productId }, include: { ingredient: true, uom: true } });
    res.json({ data });
  }),
);

// ---------- Modifier recipes (per-modifier deltas) ----------
export const modifierRecipesRouter = Router();
modifierRecipesRouter.use(authenticate);

const ModifierRecipeBody = z.object({
  ingredientId: z.string().min(1),
  qtyDelta: z.number(), // may be negative (e.g. Less Sugar −10g)
  uomId: z.string().min(1),
});

// GET /v1/modifier-recipes?modifierId=
modifierRecipesRouter.get(
  '/',
  validate({ query: z.object({ modifierId: z.string() }) }),
  asyncHandler(async (req, res) => {
    const { outletId } = requireUser(req);
    const { modifierId } = req.query as { modifierId: string };
    const data = await prisma.modifierRecipe.findMany({
      where: { modifierId, modifier: { group: { outletId } } },
      include: { ingredient: { include: { uom: true } }, uom: true },
    });
    res.json({ data });
  }),
);

// PUT /v1/modifier-recipes/:modifierId  → replace deltas for a modifier
modifierRecipesRouter.put(
  '/:modifierId',
  manage,
  validate({ params: z.object({ modifierId: z.string() }), body: z.object({ lines: z.array(ModifierRecipeBody) }) }),
  asyncHandler(async (req, res) => {
    const { outletId, id: actorId } = requireUser(req);
    const modifierId = req.params.modifierId as string;
    const { lines } = req.body as { lines: z.infer<typeof ModifierRecipeBody>[] };

    // Ensure the modifier belongs to a group in this outlet.
    const modifier = await prisma.modifier.findFirst({
      where: { id: modifierId, group: { outletId } },
      select: { id: true },
    });
    if (!modifier) throw errors.notFound('Modifier not found');

    for (const l of lines) await assertUomConsistency(outletId, l.ingredientId, l.uomId);

    await prisma.$transaction(async (tx) => {
      await tx.modifierRecipe.deleteMany({ where: { modifierId } });
      if (lines.length) {
        await tx.modifierRecipe.createMany({
          data: lines.map((l) => ({ id: newId(), modifierId, ingredientId: l.ingredientId, qtyDelta: l.qtyDelta, uomId: l.uomId })),
        });
      }
    });
    await audit({ actorUserId: actorId, action: 'replace', entity: 'modifier_recipe', entityId: modifierId, diff: { lines } });

    const data = await prisma.modifierRecipe.findMany({ where: { modifierId }, include: { ingredient: true, uom: true } });
    res.json({ data });
  }),
);
