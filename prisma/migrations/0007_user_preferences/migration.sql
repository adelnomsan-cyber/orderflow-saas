-- Interface preferences per user: theme (light/dark) and language (en/ar).
--
-- They live on the user, not the tenant, so they follow the person across workspaces and
-- devices. The client also caches them locally so the first paint is already correct.

ALTER TABLE "users" ADD COLUMN "preferences" JSONB NOT NULL DEFAULT '{}';
