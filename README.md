# OrderFlow

Multi-tenant order and inventory management SaaS: a modular monolith with an Express API, a
separately deployable worker, PostgreSQL as the source of truth, and a test suite that covers
the correctness and security scenarios in the specification.

This repository is the P0 core release. What is implemented, what is not, and how it was
verified are listed below rather than left for a reviewer to discover.

## Stack

- Node.js 22, TypeScript strict, Express 5, Zod, Pino
- PostgreSQL 16 with Prisma (schema + migrations), raw SQL for locks and RLS
- Redis + BullMQ for the outbox relay and notifications (two Redis instances: queue and cache)
- Argon2id passwords, short-lived JWT access tokens, opaque rotating refresh tokens
- Vitest + Supertest for unit, integration and end-to-end tests; k6 for load

## Quick start (no database needed)

```bash
npm ci
cp .env.example .env
npm test          # 99 tests, in-memory store, no external services
npm run dev       # API on http://localhost:3000
```

The default `STORE=memory` runs the whole API against an in-process store that implements the
same repository interfaces as the PostgreSQL adapter, with a real transaction boundary. It
exists so the suite and the demo run from a clean clone with nothing installed.

## Quick start (full stack)

```bash
cp .env.example .env      # set JWT_SECRET, keep EXPOSE_DEV_TOKENS=false in production
docker compose up --build # api, worker, postgres, redis-queue, redis-cache, mailcatcher
npm run db:migrate        # prisma migrate deploy
npm run db:seed           # two demo tenants with products, stock and orders
```

Mail catcher UI: http://localhost:1080. API health: `/health/live`, `/health/ready`.

Seeded demo accounts (password `Str0ngPassword!23`): `owner@northwind.demo` (Northwind Supply,
USD) and `owner@kite.demo` (Kite Hardware, EUR).

### Proving the PostgreSQL path without a database server

```bash
npx tsx scripts/verify-postgres.ts
```

Starts an embedded PostgreSQL, applies both migrations, runs the seed, then drives the API
through registration, the last-unit race, payment, shipment, delivery, a refund, the reports,
the audit trail and a cross-tenant read. It prints one line per check and exits non-zero on the
first failure.

## Architecture

```
apps/api      HTTP layer: config, middleware, routers, services per module
apps/worker   outbox relay, notification consumer, reservation expiry
packages/domain      pure business rules (no Express, no Prisma, no SDKs)
packages/contracts   Zod request schemas shared by the API and its clients
packages/db          records, repository interfaces, in-memory store
prisma        schema, migrations, seed
tests         integration, e2e and load
docs          architecture, ERD, ADRs, API, security, benchmarks
```

Request flow: browser → proxy → Express → request id → auth → tenant membership → capability
→ validation → controller → service/domain → repository → PostgreSQL (+ outbox row in the same
transaction). The worker drains the outbox to Redis/BullMQ and runs the expiry scan.

Decisions and their trade-offs are recorded in `docs/adr/`.

## API

All tenant routes are under `/api/v1/tenants/:tenantId` and verify membership on every
request. Auth routes and the signed webhook are the exceptions.

| Area | Routes |
| --- | --- |
| Auth | `POST /auth/register`, `/verify-email`, `/login`, `/refresh`, `/logout`, `/forgot-password`, `/reset-password` |
| Workspaces | `GET/POST /tenants`, `POST /tenants/invitations/accept` |
| Membership | `GET /members`, `PATCH /members/:id`, `GET/POST /invitations` |
| Catalog | `GET/POST /products`, `GET/PATCH/DELETE /products/:id`, `GET/POST /categories` |
| Customers | `GET/POST /customers`, `GET/PATCH /customers/:id` |
| Inventory | `GET /inventory`, `POST /inventory/adjustments`, `GET /inventory/movements`, `GET/POST /warehouses` |
| Orders | `GET/POST /orders`, `GET /orders/:id`, `POST /orders/:id/{cancel,process,ship,deliver}` |
| Payments | `POST/GET /orders/:id/payments`, `POST /payments/:id/refunds`, `POST /webhooks/payments/:provider` |
| Reporting | `GET /reports/dashboard`, `/reports/sales`, `/reports/stock`, `GET /audit-logs` |

Error envelope: `{"error":{"code","message","requestId","details?"}}` with the status codes from
the spec (400, 401, 403, 404, 409, 422, 429, 500). Money is always an integer minor-unit string.
Lists are cursor paginated on `(created_at, id)`, default 25, max 100.

`docs/api/openapi.yaml` is the machine-readable contract.

## What is verified

`npm run verify` runs lint, typecheck and the coverage gate. The suite maps to the acceptance
criteria:

| AC | Test |
| --- | --- |
| AC-01 | `README` quick start plus CI migration smoke |
| AC-02 | `tests/integration/auth.test.ts` |
| AC-03 | `tests/integration/tenancy.test.ts` |
| AC-04 | `tests/integration/tenancy.test.ts` |
| AC-05 | `tests/integration/orders.test.ts` (last unit race) |
| AC-06 | `tests/integration/orders.test.ts` (aggregation, full rollback) |
| AC-07 | `tests/integration/orders.test.ts`, `payments.test.ts`, `worker.test.ts` |
| AC-08 | `tests/integration/payments.test.ts` |
| AC-09 | `tests/integration/payments.test.ts` |
| AC-10 | `tests/integration/worker.test.ts` |
| AC-11 | `tests/integration/orders.test.ts` |
| AC-12 | `tests/integration/payments.test.ts` |
| AC-13 | `tests/e2e/demo-flow.test.ts` |
| AC-14 | `.github/workflows/ci.yml` (lint, typecheck, tests, migration drift, audit, images) |

Coverage at the time of writing: statements 85.5%, branches 72%, functions 87.2%, lines 89.2%.
The domain package is above 95%.

## Known limitations

Stated plainly, because a portfolio project should not overclaim:

- **The PostgreSQL adapter is verified but not load-tested.** `packages/db/src/prisma-store.ts`
  runs the migrations, the seed and the whole journey against a real PostgreSQL server through
  `npx tsx scripts/verify-postgres.ts` (which starts an embedded PostgreSQL, so it needs no
  service). That script is the proof: last-unit race resolved by row locks, capture, shipment,
  refund ceiling, report, audit and tenant isolation. What it does not cover is concurrency at
  scale; there is no k6 run yet.
- **The integration suite still runs against the in-memory store.** Same services, different
  adapter. Running the suite against PostgreSQL is the next test-harness task.
- **No web client yet.** The API and worker are done; `apps/web` (React + Vite + TanStack
  Query) is the next milestone. There is no dashboard UI to screenshot today.
- **Benchmarks are not measured.** `tests/load/order-flow.js` and the targets in
  `docs/benchmarks/README.md` are the plan; no k6 run has been recorded on this machine.
- **RLS is not applied.** `docs/security/rls.sql` holds the P1 policies; P0 enforces tenancy in
  the service layer plus composite foreign keys.
- **Mock payment provider only.** Stripe test mode is P1.
- Redis is optional in the current wiring: without `REDIS_QUEUE_URL` the worker uses an
  in-process queue.

## License

Unlicensed, private work in progress. Ownership and license to be agreed before publishing.
