-- PostgreSQL row level security for tenant tables (spec 09, P1 scope).
--
-- NOT part of the P0 migration set: the P0 runtime connects as the owner role and enforces
-- tenancy in the service layer plus composite foreign keys. Apply this script when the
-- deployment moves to a non-owner application role, as the spec requires (no BYPASSRLS,
-- tenant context set transaction-locally, default deny when absent).
--
--   psql "$ADMIN_DATABASE_URL" -f docs/security/rls.sql
--
-- The application then wraps every request transaction with:
--   SELECT set_config('app.tenant_id', $1, true);
-- (parameterized, transaction-local, on the same pooled connection that runs the queries).

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'memberships','invitations','categories','products','warehouses','inventory',
    'stock_movements','stock_reservations','customers','orders','order_items','payments',
    'refunds','shipments','idempotency_keys','outbox_events','notifications','audit_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      tbl
    );
  END LOOP;
END;
$$;

-- Audit rows are written by the application role but never updated or deleted; the
-- append-only trigger in 0002_integrity_checks already enforces that.
