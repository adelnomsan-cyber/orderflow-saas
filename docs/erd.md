# Entity relationship diagram

```mermaid
erDiagram
  users ||--o{ memberships : has
  tenants ||--o{ memberships : has
  tenants ||--o{ invitations : issues
  users ||--o{ sessions : owns
  users ||--o{ user_tokens : owns
  tenants ||--o{ categories : owns
  categories ||--o{ products : groups
  tenants ||--o{ products : owns
  tenants ||--o{ warehouses : owns
  products ||--o{ inventory : stocked
  warehouses ||--o{ inventory : holds
  products ||--o{ stock_movements : ledger
  tenants ||--o{ customers : owns
  customers ||--o{ orders : places
  tenants ||--o{ orders : owns
  orders ||--o{ order_items : contains
  products ||--o{ order_items : snapshotted
  orders ||--o{ stock_reservations : holds
  orders ||--o{ payments : paid_by
  payments ||--o{ refunds : refunded_by
  orders ||--o{ shipments : shipped_by
  tenants ||--o{ audit_logs : records
  tenants ||--o{ outbox_events : emits
  outbox_events ||--o{ notifications : notifies
```

Every tenant-owned table carries `tenant_id NOT NULL`; references to another tenant-owned row
use a composite foreign key on `(tenant_id, id)` backed by `@@unique([tenant_id, id])`, so a
cross-tenant relationship cannot be written even by a buggy service.

Integrity that the schema language cannot express lives in
`prisma/migrations/0002_integrity_checks/migration.sql`: `0 <= reserved <= on_hand`, positive
quantities, line totals equal to unit price times quantity, at most one in-flight payment
attempt per order, ISO currency codes, and an append-only trigger on `audit_logs`.
