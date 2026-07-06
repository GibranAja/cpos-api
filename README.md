# CIAAAA POS — Backend API

Single system of record for the CIAAAA POS platform (Express + TypeScript + PostgreSQL).
Money is **integer rupiah**; all domain data is scoped by `outlet_id`. This build covers
**Phase 1 (foundations)** and **Phase 2 (catalog + orders)** of the PRD.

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

## Not in this build (later PRD phases)
Inventory/recipes + auto stock deduction, full offline sync deltas, reports/COGS, CSV import,
optimistic locking UI, Redis cache/rate-limit, load balancing/metrics. The DB schema already
includes the inventory/ledger tables for forward-compatibility.
