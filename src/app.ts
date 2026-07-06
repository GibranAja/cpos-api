import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { logger } from './lib/logger';
import { errorHandler, notFoundHandler } from './middleware/error';
import { openApiSpec } from './openapi/spec';

import { authRouter } from './modules/auth/auth.routes';
import { shiftsRouter } from './modules/shifts/shifts.routes';
import { outletsRouter } from './modules/outlets/outlets.routes';
import { storeProfileRouter } from './modules/store-profile/store-profile.routes';
import { usersRouter } from './modules/users/users.routes';
import { categoriesRouter } from './modules/categories/categories.routes';
import { productsRouter } from './modules/products/products.routes';
import { modifierGroupsRouter } from './modules/modifiers/modifiers.routes';
import { paymentMethodsRouter } from './modules/payment-methods/payment-methods.routes';
import { catalogRouter } from './modules/catalog/catalog.routes';
import { ordersRouter } from './modules/orders/orders.routes';
import { uomRouter } from './modules/inventory/uom.routes';
import { suppliersRouter } from './modules/inventory/suppliers.routes';
import { ingredientsRouter } from './modules/inventory/ingredients.routes';
import { productRecipesRouter, modifierRecipesRouter } from './modules/inventory/recipes.routes';
import { purchasesRouter } from './modules/inventory/purchases.routes';
import { adjustmentsRouter } from './modules/inventory/adjustments.routes';
import { stockMovementsRouter, inventoryRouter } from './modules/inventory/inventory.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { auditRouter } from './modules/audit/audit.routes';
import { metricsMiddleware, getMetrics } from './lib/metrics';

const pkgVersion = process.env.npm_package_version ?? '0.1.0';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', true);
  app.use(helmet());
  app.use(
    cors({
      origin: env.corsOrigins.length ? env.corsOrigins : true,
      credentials: true,
    }),
  );
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(pinoHttp({ logger, genReqId: (req) => (req.headers['x-request-id'] as string) ?? undefined }));
  app.use(metricsMiddleware);

  // Ops (no auth)
  app.get('/v1/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/v1/version', (_req, res) =>
    res.json({ name: 'kasircia-api', version: pkgVersion, env: env.APP_ENV }),
  );
  app.get('/v1/metrics', (_req, res) => res.json(getMetrics()));

  // Docs
  app.use('/v1/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec as object));

  // Domain routes
  const v1 = express.Router();
  v1.use('/auth', authRouter);
  v1.use('/shifts', shiftsRouter);
  v1.use('/outlets', outletsRouter);
  v1.use('/store-profile', storeProfileRouter);
  v1.use('/users', usersRouter);
  v1.use('/categories', categoriesRouter);
  v1.use('/products', productsRouter);
  v1.use('/modifier-groups', modifierGroupsRouter);
  v1.use('/payment-methods', paymentMethodsRouter);
  v1.use('/catalog', catalogRouter);
  v1.use('/orders', ordersRouter);
  // Inventory & recipes (Phase 3)
  v1.use('/uom', uomRouter);
  v1.use('/suppliers', suppliersRouter);
  v1.use('/ingredients', ingredientsRouter);
  v1.use('/product-recipes', productRecipesRouter);
  v1.use('/modifier-recipes', modifierRecipesRouter);
  v1.use('/purchases', purchasesRouter);
  v1.use('/stock-adjustments', adjustmentsRouter);
  v1.use('/stock-movements', stockMovementsRouter);
  v1.use('/inventory', inventoryRouter);
  // Reports (Phase 5)
  v1.use('/reports', reportsRouter);
  // Audit log viewer (Phase 6)
  v1.use('/audit-logs', auditRouter);
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
