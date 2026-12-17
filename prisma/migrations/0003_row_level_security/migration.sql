-- Row level security for every tenant-owned table (spec 09, P1).
--
-- Two policies per table:
--   tenant_isolation  rows are visible and writable only when app.tenant_id matches
--   system_access     the worker and the payment webhook, which legitimately act across
--                     tenants, set app.system = 'on' inside their own transaction
--
-- Default is deny: with neither setting present, a query returns nothing and a write fails.
-- The settings are transaction-local (`set_config(..., true)`), so a pooled connection cannot
-- leak one tenant's context into the next request.
--
-- RLS is ENABLED, not FORCED, so the table owner (the migration role) still bypasses it. The
-- application connects as a separate, non-owner role - see scripts/setup-app-role.sql - and
-- that role is what these policies constrain.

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
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY system_access ON %I USING (current_setting(''app.system'', true) = ''on'') WITH CHECK (current_setting(''app.system'', true) = ''on'')',
      tbl
    );
  END LOOP;
END;
$$;

-- webhook_events rows can legitimately have no tenant until the event is reconciled, so the
-- table is left without RLS and is only written by the webhook path.
