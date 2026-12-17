-- Invariants Prisma's schema language cannot express (spec 04/05/06). Hand-written and
-- reviewed; every one of these mirrors a rule enforced in packages/domain as well, so the
-- database is a second line of defence rather than the only one.

-- Inventory: 0 <= reserved <= on_hand (spec 04 data model).
ALTER TABLE "inventory"
  ADD CONSTRAINT "inventory_quantities_non_negative" CHECK ("on_hand" >= 0 AND "reserved" >= 0),
  ADD CONSTRAINT "inventory_reserved_within_on_hand" CHECK ("reserved" <= "on_hand");

-- Quantities and money are positive/zero where the spec says so.
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_quantity_positive" CHECK ("quantity" > 0),
  ADD CONSTRAINT "order_items_unit_price_non_negative" CHECK ("unit_price_minor" >= 0),
  ADD CONSTRAINT "order_items_line_total_non_negative" CHECK ("line_total_minor" >= 0),
  ADD CONSTRAINT "order_items_line_total_matches" CHECK ("line_total_minor" = "unit_price_minor" * "quantity");
ALTER TABLE "products" ADD CONSTRAINT "products_price_non_negative" CHECK ("price_minor" >= 0);
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_non_negative" CHECK ("total_minor" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_positive" CHECK ("amount_minor" > 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_positive" CHECK ("amount_minor" > 0);
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_enum" CHECK ("role" IN ('OWNER','MANAGER','STAFF','VIEWER'));

-- At most one in-flight payment attempt per order (spec 07: "Allow at most one active
-- attempt per order").
CREATE UNIQUE INDEX "payments_one_active_attempt_per_order"
  ON "payments" ("tenant_id", "order_id")
  WHERE "status" IN ('PENDING', 'REQUIRES_ACTION');

-- Stock reservation lookups for the expiry worker.
CREATE INDEX "stock_reservations_active_due" ON "stock_reservations" ("expires_at")
  WHERE "state" = 'ACTIVE';

-- Audit log is append-only: updates and deletes are rejected by the database, not only by
-- application convention.
CREATE OR REPLACE FUNCTION "audit_logs_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_no_update" BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_append_only"();

-- Currency is a 3-letter code everywhere it appears.
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "orders" ADD CONSTRAINT "orders_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "payments" ADD CONSTRAINT "payments_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');
