# Row level security

Tenant isolation is enforced twice: in the service layer, and in PostgreSQL. The database
layer is the one that still holds when a bug, a raw query or a new endpoint forgets a
`tenant_id` filter, so it is the layer the tests prove.

## What is in place

- `prisma/migrations/0003_row_level_security` enables RLS on 18 tenant tables and creates two
  policies on each:
  - `tenant_isolation` - a row is visible and writable only when its `tenant_id` equals
    `nullif(current_setting('app.tenant_id', true), '')::uuid`.
  - `system_access` - the outbox relay, the notification consumer, the payment webhook and the
    auth path act across tenants; they set `app.system = 'on'` in their own transaction.
- With neither setting present the default is deny: reads return nothing, writes fail with
  `new row violates row-level security policy`.
- Both settings are transaction-local (`set_config(..., true)`), so a pooled connection cannot
  carry one request's tenant into the next. `packages/db/src/prisma-store.ts` sets them inside
  `store.transaction(fn, { tenantId })` / `{ system: true }`.
- `scripts/setup-app-role.sql` creates the `orderflow_app` role: `LOGIN NOBYPASSRLS`, no
  superuser, granted DML on the schema. RLS is enabled but not forced, so the owner role (the
  migration user) still bypasses it - which is exactly why the application must not use it.

## Deploying it

```bash
psql "$ADMIN_DATABASE_URL" -f scripts/setup-app-role.sql     # once per database
# then point the app at orderflow_app:
DATABASE_URL=postgresql://orderflow_app:...@host:5432/orderflow
```

`webhook_events` is deliberately left without RLS: an event can arrive before it can be
attributed to a tenant, and only the webhook path writes to it.

## How it is proved

`tests/integration/rls.test.ts` starts a real PostgreSQL, applies the migrations, creates the
application role and then runs every assertion **as that role, with the application code
nowhere in the path**:

| Assertion | Result |
| --- | --- |
| No context: `SELECT count(*) FROM products` | 0 rows |
| Tenant A context: products visible | only tenant A's |
| Tenant A context, tenant B's product and order by primary key | 0 rows |
| Tenant A context, `UPDATE` tenant B's product | 0 rows affected |
| Tenant A context, `INSERT` a row owned by tenant B | rejected, `row-level security` |
| `app.system = 'on'` | both tenants visible; the flag does not survive the transaction |
| Table owner, same queries | both tenants visible (so the invisibility above is the policy, not missing data) |
| `pg_class.relrowsecurity` on the 18 tables; `pg_roles.rolbypassrls` for `orderflow_app` | all enabled; bypass false |
| `UPDATE audit_logs` as the application role | rejected by the append-only trigger |
