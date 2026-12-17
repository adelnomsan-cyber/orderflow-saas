# Architecture

## Shape

Modular monolith: one API deployment, one worker deployment, PostgreSQL as the source of
truth, Redis for queues and read-through cache. Modules are `auth`, `tenants`, `memberships`,
`catalog`, `customers`, `inventory`, `orders`, `payments`, `shipping`, `reporting`, `audit`,
`notifications`. Controllers translate HTTP, services own use cases, `packages/domain` owns the
invariants, repositories execute scoped queries.

## Dependency rule

`packages/domain` imports nothing but Node built-ins. It cannot see Express, Prisma, Zod or a
provider SDK. Services depend on repository interfaces from `packages/db`, never on Prisma.
Providers (payments, shipping, mail) sit behind interfaces and are selected in
`apps/api/src/container.ts`, the single composition root.

## Request path

```
client -> proxy -> Express
  requestContext        request id, echoed as x-request-id
  helmet / cors         CSP, exact origin allowlist
  authenticate          JWT verify, then session row re-check (revocation wins over expiry)
  resolveTenant         membership row -> 404 when absent or foreign
  requireCapability     role matrix from the spec
  parse(schema)         Zod -> 422 with field paths
  service               use case, inside store.transaction
  repository            tenant-scoped queries
  domain                invariants: stock, state machine, money, refund ceiling
```

## Transaction boundaries

Every write use case runs inside `store.transaction`. The in-memory store snapshots and
restores, which is what makes the rollback tests real. The PostgreSQL adapter will map the same
call to an interactive transaction and take `SELECT ... FOR UPDATE` locks on the inventory rows
in the deterministic key order that `sortForLocking` produces, which is what removes the
last-unit race.

Business state and its outbox row are committed together. The relay claims with a short lease,
publishes a stable event id, and marks dispatched; consumers deduplicate in the database,
because delivery is at-least-once.

## Payments

`PaymentProvider` (create, status, refund, cancel, verifyEvent) is the only surface the
payment service sees. The mock provider signs webhooks with `t=<ts>,v1=<hmac>` over the raw
body, enforces a 300-second tolerance, and keeps provider-side state so out-of-order events can
be reconciled against it. Order state only advances on a verified capture that matches the
attempt's amount and currency. A capture that arrives after the reservation was released
produces a refund and an exception event instead of a fulfillment.

## Failure behaviour

- Deadlock/serialization failures are retried with bounded jitter (service level).
- Outbox publishes retry with exponential backoff, capped attempts, `lastError` retained.
- The reservation scanner holds while a payment is in flight or unknown, and only releases when
  the provider says it is definitively unpaid.
- Every error response carries the request id that appears in the logs.
