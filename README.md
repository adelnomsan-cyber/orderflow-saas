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
npm ci            # installs workspaces and generates the Prisma client (postinstall)
npm test          # 99 tests against the in-memory store; no services, no .env needed
npm run dev       # API on http://localhost:3000
```

That is the whole setup: a fresh clone with no `.env`, no PostgreSQL and no Redis runs the
suite and the API. `npm ci` generates the Prisma client for you; if you install with
`--ignore-scripts` you must run `npx prisma generate` yourself.

Try it with curl:

```bash
curl -s localhost:3000/health/live
curl -s -X POST localhost:3000/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"Str0ngPassword!23","displayName":"You","organizationName":"My Shop"}'
```

With `EXPOSE_DEV_TOKENS=true` (the default in `.env.example`, and what the tests use) the
register response carries `devVerificationToken`; post it to `/auth/verify-email`, then log in.
In production that flag is rejected at startup, and the token only goes out by mail.

## Quick start (full stack)

```bash
cp .env.example .env      # set JWT_SECRET; compose sets NODE_ENV=production and EXPOSE_DEV_TOKENS=false
docker compose up --build # api, worker, postgres, redis-queue, redis-cache, mailcatcher
npm run db:migrate        # prisma migrate deploy
npm run db:seed           # two demo tenants with products, stock and orders
```

Compose runs the API and worker with `STORE=postgres` against the database service, so this
quick start is the real path: PostgreSQL, row level security available, nothing lost on restart.
The same sequence is executed on every push by the `compose-smoke` CI job, which builds the
stack, migrates, seeds, waits for readiness and runs `scripts/smoke.sh` through the proxy.

Open http://localhost:8080 for the app (Nginx serves the built client and proxies `/api` to
the API container, so the browser only ever talks to one origin). Mail catcher UI:
http://localhost:1080. API health: `/health/live`, `/health/ready`.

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

## Deploying it somewhere free

The stack is three containers plus two managed services, and every knob is an environment
variable, so the same images run anywhere that can host containers:

| Piece | What it needs | Free-tier shape |
| --- | --- | --- |
| `web` | any container host | a small always-on container or static host serving `apps/web/dist` |
| `api` | Node 22, 512 MB is enough for the demo | one small container, `STORE=postgres`, `EXPOSE_DEV_TOKENS=false` |
| `worker` | same image family as the API | one small container, or scale to zero for a demo |
| PostgreSQL | a managed instance with backups | the smallest managed Postgres |
| Redis | optional for the demo | omit it: the worker falls back to an in-process queue |

Set at minimum `DATABASE_URL`, `JWT_SECRET` (32+ random characters), `APP_ORIGIN` (the public
URL of the web container), `PAYMENT_WEBHOOK_SECRET`, and `NODE_ENV=production`; the API
refuses to start in production with the development JWT secret or with `EXPOSE_DEV_TOKENS` on.
Run `npx prisma migrate deploy` once and `npm run db:seed` for the demo tenants.

The step-by-step walkthrough - exact commands, the environment variables production requires,
the order to run them in, verification, update and rollback - is in
[docs/deployment.md](docs/deployment.md). Nothing here has been deployed yet, and no hosting
account exists; the first deploy is a separate, deliberate step.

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
| AC-08 | `tests/integration/payments.test.ts`, `stripe.test.ts`, `paymob.test.ts` |
| AC-09 | `tests/integration/payments.test.ts` |
| AC-10 | `tests/integration/worker.test.ts` |
| AC-11 | `tests/integration/orders.test.ts` |
| AC-12 | `tests/integration/payments.test.ts` |
| AC-13 | `tests/e2e/demo-flow.test.ts` |
| AC-14 | `.github/workflows/ci.yml` (lint, typecheck, tests, migration drift, audit, all three images, and `compose-smoke` which runs the compose stack end to end) |

Coverage at the time of writing: statements 85.5%, branches 72%, functions 87.2%, lines 89.2%.
The domain package is above 95%.

## If something fails

| Symptom | Cause and fix |
| --- | --- |
| `Cannot find module '.prisma/client/default'` | The client was not generated. Run `npx prisma generate`, or reinstall without `--ignore-scripts`. |
| `Invalid configuration: ...` at startup | A required variable is missing or malformed; the message names the field. |
| `prisma migrate deploy` cannot connect | `DATABASE_URL` is wrong or PostgreSQL is not up. The config falls back to the compose default only for `generate`/`validate`. |
| `STORE=postgres requires DATABASE_URL` | Set it, or leave `STORE=memory` for the demo. |

## Known limitations

Stated plainly, because a portfolio project should not overclaim:

- **The integration suite still runs against the in-memory store.** Same services, different
  adapter. Two suites do hit a real PostgreSQL: `npx tsx scripts/verify-postgres.ts` walks the
  whole order journey against one (last-unit race resolved by row locks, capture, shipment,
  refund ceiling, report, audit, tenant isolation) and `tests/integration/rls.test.ts` proves
  row level security as a non-owner role.
- **The load baseline is measured on one small machine, not a benchmark host.** Real numbers,
  with the environment and the limits of the measurement, are in `docs/benchmarks/README.md`.
  Headline: 81 req/s, 0 errors, all invariants held at 50 concurrent users on 1 vCPU shared with
  PostgreSQL, and the spec's p95 targets were missed there while they are met at 5 users.
- **No k6 run.** k6 is not installed in the build environment, so the numbers come from
  `scripts/bench-load.ts`, which drives the same requests; `tests/load/order-flow.js` is the k6
  script with the same thresholds for a host that has k6.
- **RLS only bites when the app connects as the non-owner role.** Migration
  `0003_row_level_security` enables the policies and `scripts/setup-app-role.sql` creates the
  `orderflow_app` role; a deployment that keeps connecting as the owner bypasses them. The
  application still enforces tenancy in the service layer as well. Details:
  `docs/security/rls.md`.
- **Stripe is test mode only.** The adapter sits behind the existing `PaymentProvider`
  interface, the webhook verifies a real signed test event, and no live key exists anywhere in
  this tree.
- Redis is optional in the current wiring: without `REDIS_QUEUE_URL` the worker uses an
  in-process queue.
- One high-severity advisory (a ReDoS in `effect`) reaches this tree only through the Prisma
  CLI, which is a build tool and never ships. `scripts/audit-gate.mjs` blocks the build on high
  or critical advisories in the production closure and prints dev-only ones; clearing it means
  downgrading Prisma to 6.x, which is breaking, so it is a documented exception rather than a
  silent pass.
- No container image has been built yet: this sandbox has no Docker daemon. Each Dockerfile's
  command sequence was instead run in a directory containing only the files copied up to that
  layer, including a real `npm ci` per image, which reproduced the ordering bug that broke the
  first GitHub build and then proved the fix. That is not the same as building the image.
- The secret scan step is skipped while the repository is private, because gitleaks-action
  needs a licence for private repositories. It is not a passing check today: it starts running
  the moment the repository is made public, and the first public run is the first time it has
  ever executed here.
- The runtime image ships development dependencies because it runs TypeScript through tsx. A
  compiled build would slim it down; that is a deliberate demo-grade tradeoff, noted in the
  Dockerfile.

## License

Unlicensed, private work in progress. Ownership and license to be agreed before publishing.
