# CIAAAA POS — Backend API

Single system of record for the CIAAAA POS platform (Express + TypeScript + PostgreSQL).
Money is **integer rupiah**; all domain data is scoped by `outlet_id`. This build covers
PRD **Phases 1–5**: foundations, catalog + orders, inventory & recipes (auto stock
deduction), sync warnings, and reports (COGS/margin, exports).

## Quick start

```bash
# 1. Start Postgres (and Redis, unused in v1 but ready)
docker compose up -d

# 2. Install deps
npm install

# 3. Configure env (defaults already match docker-compose)
cp .env.example .env   # already provided

# 4. Create schema + generate client
npm run migrate         # prisma migrate dev
npm run seed            # seed outlet, catalog, users

# 5. Run
npm run dev             # http://localhost:3000
```

### Seeded logins
- Admin: `admin@ciaaaa.test` / `admin1234`
- Cashier (Pering Ersiya): `kasir@ciaaaa.test` / `kasir1234`

## Key endpoints (`/v1`)
- `GET /health`, `GET /version`, `GET /docs` (OpenAPI UI)
- `POST /auth/login|refresh|logout`, `GET /auth/me`
- `POST /shifts/open|close`, `GET /shifts/current`
- `GET /catalog` — aggregate, ETag/304, `?updatedSince=` delta-sync
- `POST /orders` (idempotent; server computes money), `POST /orders/sync`, `GET /orders`, `GET /orders/:id`, `POST /orders/:id/void`
- Master data: `products`, `categories`, `modifier-groups` (+ nested `modifiers`), `payment-methods`, `store-profile`, `users`, `outlets`
- Inventory: `uom`, `ingredients`, `suppliers`, `product-recipes/:productId` (PUT), `modifier-recipes/:modifierId` (PUT), `purchases`, `stock-adjustments` (+ `/waste`), `stock-movements` (ledger), `inventory/summary`, `inventory/low-stock`
- Reports: `reports/summary`, `/sales-timeseries`, `/top-products`, `/cogs-margin`, `/export?format=csv`

### Inventory behaviour
- **Auto stock deduction on sale:** each order deducts the effective recipe (base `product_recipe`
  + selected `modifier_recipe` deltas) × qty and writes a `stock_movement(type=sale)` ledger row.
- **Insufficient stock = allow + warn:** the sale always succeeds; stock may go negative and a
  `warnings[]` array is returned. Void reverses the deductions.
- **UoM consistency:** recipe lines must use the ingredient's UoM (rejected otherwise).
- Ingredient `currentStock` changes only via the ledger (purchase / adjustment / waste / sale).

### Order create example
```http
POST /v1/orders
Authorization: Bearer <token>
Idempotency-Key: 018f-...-uuid

{ "paymentMethod": "tunai", "cashReceived": 100000,
  "items": [{ "productId": "<id>", "modifierIds": ["<large>","<normal>"], "qty": 2 }] }
```
The server computes `unitPrice = basePrice + Σ priceDelta`, `total`, assigns `CMC-####`, and
returns the same order on any re-send of the idempotency key.

## Scripts
`npm run dev | build | start | typecheck | migrate | seed | test`

## Not in this build (Phases 6–7)
Human-error hardening (optimistic locking, CSV bulk import with dry-run, price history, manager
approval workflow), Redis-backed cache/rate-limit/idempotency, load balancing, metrics/Sentry,
read replicas. Reports currently use a 30s in-memory cache instead of Redis.
