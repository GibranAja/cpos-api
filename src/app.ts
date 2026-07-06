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

  // Ops (no auth)
  app.get('/v1/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/v1/version', (_req, res) =>
    res.json({ name: 'kasircia-api', version: pkgVersion, env: env.APP_ENV }),
  );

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
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
