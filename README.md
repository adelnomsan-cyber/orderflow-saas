# OrderFlow

Multi-tenant order and inventory management for small shops, built as a modular monolith: an
Express API, a separately deployable worker, PostgreSQL as the source of truth, and a mobile
first React client. One deployable stack, no microservice tax.

<p align="center">
  <img src="docs/screenshots/orderflow-02-dashboard-top.png" width="270" alt="Dashboard on a phone" />
  <img src="docs/screenshots/orderflow-03-orders-top.png" width="270" alt="Order list on a phone" />
  <img src="docs/screenshots/orderflow-05-stock-top.png" width="270" alt="Stock on a phone" />
</p>

The screens a shop works in: dashboard, order list, order detail (state, payments, refunds and the
printable invoice), stock, products, customers, discounts, analytics, team, audit log and settings.
The interface is bilingual (English and Arabic, right-to-left included) with a light and a dark theme.

## The problem it solves

A small shop selling online and in person needs three things to agree at all times: what is in
stock, what has been ordered, and what has been paid. When they disagree, the shop oversells
something it does not have, or charges someone twice, or refunds money it never captured. Each
of those is a conversation with an angry customer, and most of them start with two people
editing the same row.

OrderFlow is built around the three places where that goes wrong:

- **The last unit.** Two buyers, one unit left. The order that loses the race is told no,
  cleanly, and stock never goes negative. Row locks taken in a deterministic order plus a
  database check constraint make the outcome the same however the requests interleave.
- **The duplicate charge.** A retried request, a redelivered webhook, a customer who taps twice.
  Idempotency keys on the write path and a durable webhook dedupe table make the second attempt
  a no-op that returns the first result.
- **The refund that is more than the payment.** Refunds are capped at what was captured, counted
  across concurrent requests, and a capture that arrives after the reservation expired is
  refunded automatically instead of shipping goods nobody reserved.

Tenant isolation is not a convention here either: row level security in PostgreSQL means a query
that forgets `where tenant_id = ...` still cannot read another shop's rows.

## Run it

```bash
cp .env.example .env && docker compose up --build
```

Then open http://localhost:8080, and migrate plus seed with the same commands the deployment doc
uses:

```bash
docker compose exec -T api npx prisma migrate deploy
docker compose exec -T api npm run db:seed
```

Demo accounts after seeding, password `Str0ngPassword!23`: `owner@northwind.demo` (Northwind
Supply, USD) and `owner@kite.demo` (Kite Hardware, EUR). They are demo accounts on purpose: the
login screen names them, and nothing in the seed resembles a real customer.

Without Docker: `npm install`, `cp .env.example .env`, then `npm run dev` for the API on :3000
and `npm run web:dev` for the client on :5173. With `STORE=memory` that needs no database at
all, which is how most of the tests run.

## Try it without a server

`docs/demo-hosting.md` has the free-tier path: one Docker image (`infra/docker/Dockerfile.demo`)
that serves the API and the built client from one origin, applies migrations on boot, seeds the
demo workspace if it is missing, and runs the worker's jobs inline because the free tier has no
Redis. `render.yaml` is the blueprint; Neon provides the database.

## Architecture

```
 browser (React, mobile first)
        |
        v
   nginx :8080   serves the built client, proxies /api and /health
        |
        v
   apps/api :3000  Express 5: request id -> auth -> tenant membership -> capability
        |          -> validation -> service -> domain rules -> repository
        |
        +--> packages/domain      pure rules: state machine, money, refunds, roles (no I/O)
        +--> packages/contracts   Zod schemas shared by API and client
        +--> packages/db          repository interfaces, Prisma adapter, in-memory adapter
        |
        v
   PostgreSQL 16   schema, migrations, row level security, outbox table
        ^
        |
   apps/worker     drains the outbox to the queue, sends notifications, expires reservations
```

The API and the worker share the domain and the store; only the worker runs background work, so
a slow notification cannot hold a request open. The outbox row is written in the same
transaction as the business change, which is why an email can be late but never lost or doubled.

Decisions and their trade-offs are in `docs/adr/`: the modular monolith, the outbox, the
in-memory store for tests, row level security, and the provider choices.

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

`npm run verify` runs lint, both typechecks, 232 tests with coverage, and the web build. Four
claims are worth more than the rest, so each has a test that fails if it stops being true:

| Claim | Proof |
| --- | --- |
| Two buyers racing for the last unit: one wins, stock never goes negative | `tests/integration/orders.test.ts`, last-unit race; the loser gets `INSUFFICIENT_STOCK` and the ledger still adds up |
| A tenant cannot read another tenant's rows, even with the application layer bypassed | `tests/integration/rls.test.ts`: 9 assertions against real PostgreSQL as a non-owner role, no context returns nothing, cross-tenant `SELECT`, `UPDATE` and `INSERT` all refused |
| Refunds can never exceed what was captured, including concurrent refunds | `tests/integration/payments.test.ts`, refund ceiling and concurrent refunds |
| The second factor cannot be read back, replayed or removed with a stolen session | `tests/integration/mfa.test.ts`: the secret appears once in the otpauth URI and no endpoint returns it, a right password creates no session until a code is presented, a recovery code is spent on first use, and disabling needs a working code |
| A warehouse transfer either happens on both sides or not at all | `tests/integration/inventory.test.ts`: a shortfall on the second line leaves both warehouses and the ledger untouched |
| A redelivered webhook or a retried request is a no-op | `tests/integration/payments.test.ts` and `worker.test.ts`: duplicate delivery processed once, same idempotency key returns the first result |

Two more run outside the test runner: `npx tsx scripts/verify-postgres.ts` walks the whole order
journey against a real PostgreSQL (migrations, seed, capture, shipment, refund, reports, audit,
cross-tenant read), and `npx tsx scripts/verify-seed.ts` proves the demo seed runs as the
non-owner application role. CI additionally runs `scripts/check-migration-drift.ts`, an audit
gate, the three container builds, and the compose stack end to end.

The suite maps to the acceptance criteria:

| AC | Test |
| --- | --- |
| AC-01 | this quick start, executed on every push by the `compose-smoke` CI job |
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

Coverage at the time of writing: statements 87.4%, branches 74.6%, functions 89.2%, lines 90.7%.
The domain package is above 95%.

## Performance, measured

Real numbers, with the machine they were measured on, are in
[docs/benchmarks/README.md](docs/benchmarks/README.md): 81 requests per second, zero errors and
every correctness invariant intact at 50 concurrent users on a 1 vCPU box shared with
PostgreSQL. The spec's p95 targets are met at 5 users and missed at 50 on that hardware, which
that document says plainly along with what it could not measure.

To run the load test from another machine, `tests/load/README.md` has the k6 command and the
three settings that would otherwise poison a remote run.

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

MIT, see [LICENSE](LICENSE).
