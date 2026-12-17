-- Discounts (P2, FR-10 "advanced discounts"). The rules this schema enforces are written up in
-- docs/adr/0006-discounts.md; the short version is that an order carries at most one discount,
-- a discount never exceeds the subtotal, and the amount granted is frozen on the order and on
-- the redemption row so a later edit to a code cannot rewrite what a customer was charged.

-- CreateEnum
CREATE TYPE "DiscountKind" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- CreateTable
CREATE TABLE "discounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "normalized_code" TEXT NOT NULL,
    "kind" "DiscountKind" NOT NULL,
    "percent_bp" INTEGER,
    "amount_minor" BIGINT,
    "currency" VARCHAR(3) NOT NULL,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "min_order_minor" BIGINT,
    "usage_limit" INTEGER,
    "per_customer_limit" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discount_redemptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "discount_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discount_redemptions_pkey" PRIMARY KEY ("id")
);

-- AlterTable: an order now remembers its own arithmetic.
ALTER TABLE "orders" ADD COLUMN "subtotal_minor" BIGINT;
UPDATE "orders" SET "subtotal_minor" = "total_minor" WHERE "subtotal_minor" IS NULL;
ALTER TABLE "orders" ALTER COLUMN "subtotal_minor" SET NOT NULL;
ALTER TABLE "orders" ADD COLUMN "discount_minor" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN "discount_code" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "discounts_tenant_id_normalized_code_key" ON "discounts"("tenant_id", "normalized_code");
CREATE UNIQUE INDEX "discounts_tenant_id_id_key" ON "discounts"("tenant_id", "id");
CREATE INDEX "discounts_tenant_id_created_at_id_idx" ON "discounts"("tenant_id", "created_at" DESC, "id");
CREATE UNIQUE INDEX "discount_redemptions_tenant_id_order_id_key" ON "discount_redemptions"("tenant_id", "order_id");
CREATE INDEX "discount_redemptions_tenant_id_discount_id_idx" ON "discount_redemptions"("tenant_id", "discount_id");

-- AddForeignKey
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_tenant_id_discount_id_fkey" FOREIGN KEY ("tenant_id", "discount_id") REFERENCES "discounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Invariants the schema language cannot express. A discount is exactly one kind, a percentage is
-- 1..100% in basis points, a fixed amount is positive, a window is ordered, a limit is positive,
-- and an order's total is always its subtotal minus its discount.
ALTER TABLE "discounts"
  ADD CONSTRAINT "discounts_kind_fields" CHECK (
    ("kind" = 'PERCENTAGE' AND "percent_bp" IS NOT NULL AND "amount_minor" IS NULL)
    OR ("kind" = 'FIXED_AMOUNT' AND "amount_minor" IS NOT NULL AND "percent_bp" IS NULL)
  ),
  ADD CONSTRAINT "discounts_percent_range" CHECK ("percent_bp" IS NULL OR ("percent_bp" >= 1 AND "percent_bp" <= 10000)),
  ADD CONSTRAINT "discounts_amount_positive" CHECK ("amount_minor" IS NULL OR "amount_minor" > 0),
  ADD CONSTRAINT "discounts_window_ordered" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL OR "ends_at" > "starts_at"),
  ADD CONSTRAINT "discounts_min_order_non_negative" CHECK ("min_order_minor" IS NULL OR "min_order_minor" >= 0),
  ADD CONSTRAINT "discounts_usage_limit_positive" CHECK ("usage_limit" IS NULL OR "usage_limit" > 0),
  ADD CONSTRAINT "discounts_customer_limit_positive" CHECK ("per_customer_limit" IS NULL OR "per_customer_limit" > 0);

ALTER TABLE "discount_redemptions" ADD CONSTRAINT "discount_redemptions_amount_positive" CHECK ("amount_minor" > 0);

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_discount_within_subtotal" CHECK ("discount_minor" >= 0 AND "discount_minor" <= "subtotal_minor"),
  ADD CONSTRAINT "orders_total_matches_subtotal" CHECK ("total_minor" = "subtotal_minor" - "discount_minor");

-- Row level security, the same two policies every tenant-owned table carries.
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY['discounts', 'discount_redemptions'];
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
