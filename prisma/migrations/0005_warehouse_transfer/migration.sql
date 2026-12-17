-- Warehouse transfers (P2): two movement types and a shared transfer id, so the ledger shows
-- both halves of a move as one pair. The transfer itself is one transaction in the application:
-- either both warehouses change and both ledger rows land, or neither does.

ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'TRANSFER_OUT';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'TRANSFER_IN';

ALTER TABLE "stock_movements" ADD COLUMN "transfer_id" UUID;

CREATE INDEX "stock_movements_tenant_id_transfer_id_idx" ON "stock_movements" ("tenant_id", "transfer_id");
