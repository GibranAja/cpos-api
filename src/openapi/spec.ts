/** Minimal hand-maintained OpenAPI spec for /v1/docs (Phase 1–2 surface). */
export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'CIAAAA POS API',
    version: '0.1.0',
    description:
      'Single system of record for the CIAAAA POS platform. Money is integer rupiah. ' +
      'All domain data is scoped by outlet_id. Mutating order writes take an Idempotency-Key.',
  },
  servers: [{ url: '/v1' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              details: {},
              requestId: { type: 'string' },
            },
          },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': { get: { summary: 'Liveness probe', security: [], responses: { '200': { description: 'OK' } } } },
    '/version': { get: { summary: 'Build/version info', security: [], responses: { '200': { description: 'OK' } } } },
    '/auth/login': {
      post: {
        summary: 'Login with email + password',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: { email: { type: 'string' }, password: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Tokens + user' }, '401': { description: 'Invalid credentials' } },
      },
    },
    '/auth/refresh': { post: { summary: 'Rotate access token', security: [] } },
    '/auth/me': { get: { summary: 'Current user' } },
    '/shifts/current': { get: { summary: 'Open shift for current cashier' } },
    '/shifts/open': { post: { summary: 'Open a shift with opening cash' } },
    '/shifts/close': { post: { summary: 'Close shift; returns variance' } },
    '/catalog': {
      get: {
        summary: 'Aggregate catalog (cacheable, ETag/304, delta via updatedSince)',
        parameters: [
          { name: 'updatedSince', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'If-None-Match', in: 'header', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Catalog' }, '304': { description: 'Not modified' } },
      },
    },
    '/orders': {
      get: { summary: 'List/search orders (cursor paginated)' },
      post: {
        summary: 'Create order (idempotent; server computes money)',
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['paymentMethod', 'items'],
                properties: {
                  clientId: { type: 'string', format: 'uuid' },
                  paymentMethod: { type: 'string', enum: ['tunai', 'qris'] },
                  cashReceived: { type: 'integer' },
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['productId', 'qty'],
                      properties: {
                        productId: { type: 'string' },
                        modifierIds: { type: 'array', items: { type: 'string' } },
                        qty: { type: 'integer', minimum: 1 },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: { '201': { description: 'Created' }, '200': { description: 'Duplicate (idempotent replay)' } },
      },
    },
    '/orders/sync': { post: { summary: 'Batch outbox flush (dedupe by clientId)' } },
    '/orders/{id}': { get: { summary: 'Order detail / receipt' } },
    '/orders/{id}/void': { post: { summary: 'Void order (manager/admin)' } },
    '/products': { get: { summary: 'List products' }, post: { summary: 'Create product (manager/admin)' } },
    '/categories': { get: { summary: 'List categories' }, post: { summary: 'Create category (manager/admin)' } },
    '/modifier-groups': { get: { summary: 'List modifier groups + modifiers' } },
    '/payment-methods': { get: { summary: 'List payment methods' } },
    '/store-profile': { get: { summary: 'Store profile' }, put: { summary: 'Upsert store profile (manager/admin)' } },
    '/users': { get: { summary: 'List users (admin)' }, post: { summary: 'Create user (admin)' } },
    '/outlets': { get: { summary: 'List outlets' }, post: { summary: 'Create outlet (admin)' } },
    // Inventory & recipes (Phase 3)
    '/uom': { get: { summary: 'List units of measure' }, post: { summary: 'Create UoM (manager/admin)' } },
    '/ingredients': { get: { summary: 'List ingredients' }, post: { summary: 'Create ingredient (manager/admin)' } },
    '/suppliers': { get: { summary: 'List suppliers' }, post: { summary: 'Create supplier (manager/admin)' } },
    '/product-recipes': { get: { summary: 'Base BOM for a product (?productId=)' } },
    '/product-recipes/{productId}': { put: { summary: 'Replace base recipe (UoM-consistent, manager/admin)' } },
    '/modifier-recipes': { get: { summary: 'Ingredient deltas for a modifier (?modifierId=)' } },
    '/modifier-recipes/{modifierId}': { put: { summary: 'Replace modifier deltas (manager/admin)' } },
    '/purchases': { get: { summary: 'List purchases' }, post: { summary: 'Restock → +stock ledger (manager/admin)' } },
    '/stock-adjustments': { get: { summary: 'List adjustments' }, post: { summary: 'Manual correction w/ reason (manager/admin)' } },
    '/stock-adjustments/waste': { post: { summary: 'Log waste/spillage (manager/admin)' } },
    '/stock-movements': { get: { summary: 'Stock movement ledger (read, cursor paginated)' } },
    '/inventory/summary': { get: { summary: 'Stock on hand + valuation + low-stock count' } },
    '/inventory/low-stock': { get: { summary: 'Ingredients at/below reorder level' } },
    // Reports (Phase 5)
    '/reports/summary': { get: { summary: 'Day sales, COGS, margin, by payment method' } },
    '/reports/sales-timeseries': { get: { summary: 'Daily sales series (?range=7d)' } },
    '/reports/top-products': { get: { summary: 'Top products by qty (?range=7d)' } },
    '/reports/cogs-margin': { get: { summary: 'Gross sales vs COGS & margin (?range=)' } },
    '/reports/export': { get: { summary: 'Export orders CSV (?date=)' } },
    // Human-error hardening (Phase 6)
    '/products/{id}/price-history': { get: { summary: 'Product price change history' } },
    '/products/{id}/restore': { post: { summary: 'Restore soft-deleted product (manager/admin)' } },
    '/products/import': { post: { summary: 'Bulk import products with ?dryRun= preview (manager/admin)' } },
    '/ingredients/{id}/restore': { post: { summary: 'Restore soft-deleted ingredient (manager/admin)' } },
    '/categories/{id}/restore': { post: { summary: 'Restore soft-deleted category (manager/admin)' } },
    '/users/{id}/restore': { post: { summary: 'Restore soft-deleted user (admin)' } },
    '/audit-logs': { get: { summary: 'Audit/activity log viewer (admin, cursor paginated)' } },
    '/metrics': { get: { summary: 'Runtime metrics (req rate, p50/95/99, event-loop lag)', security: [] } },
  },
} as const;
