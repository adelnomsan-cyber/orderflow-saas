-- Creates the non-owner role the application connects as, so row level security applies to it.
-- Run once, as an administrator, after the migrations:
--
--   psql "$ADMIN_DATABASE_URL" -f scripts/setup-app-role.sql
--
-- Then point the API and worker at the same database with this role's credentials, for
-- example postgresql://orderflow_app:<password>@host:5432/orderflow
--
-- The role is deliberately NOT the table owner and NOT superuser: table owners bypass RLS, so
-- connecting as the owner would make every policy below decorative.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orderflow_app') THEN
    CREATE ROLE orderflow_app LOGIN PASSWORD 'change-me-before-deploying' NOBYPASSRLS;
  END IF;
END;
$$;

GRANT CONNECT ON DATABASE orderflow TO orderflow_app;
GRANT USAGE ON SCHEMA public TO orderflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orderflow_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orderflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO orderflow_app;

-- The append-only trigger on audit_logs still applies to this role: it can insert, never update.
