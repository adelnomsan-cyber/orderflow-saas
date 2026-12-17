/**
 * Repository interfaces. Services depend on these, never on Prisma or on the store
 * implementation, which is what lets the same order/inventory code run against the
 * in-memory store in tests and PostgreSQL in deployment.
 */
import type {
  AuditRecord,
  CategoryRecord,
  CustomerRecord,
  IdempotencyRecord,
  InvitationRecord,
  DiscountRecord,
  DiscountRedemptionRecord,
  InventoryRecord,
  MembershipRecord,
  MembershipStatus,
  NotificationRecord,
  OrderItemRecord,
  OrderRecord,
  OrderState,
  OutboxRecord,
  MfaRecord,
  PaymentRecord,
  RecoveryCodeRecord,
  PaymentStatus,
  ProductRecord,
  RefundRecord,
  RefundStatus,
  ReservationRecord,
  Role,
  SessionRecord,
  ShipmentRecord,
  ShipmentStatus,
  StockMovementRecord,
  TenantRecord,
  UserRecord,
  UserTokenRecord,
  WarehouseRecord,
  WebhookEventRecord,
} from './records';

export interface Page<T> {
  items: readonly T[];
  nextCursor: string | null;
}

export interface UserRepository {
  create(input: {
    email: string;
    normalizedEmail: string;
    passwordHash: string;
    displayName: string;
    verifiedAt: Date | null;
  }): Promise<UserRecord>;
  findById(id: string): Promise<UserRecord | null>;
  findByNormalizedEmail(normalizedEmail: string): Promise<UserRecord | null>;
  update(
    id: string,
    patch: Partial<Pick<UserRecord, 'passwordHash' | 'verifiedAt' | 'displayName' | 'status' | 'preferences'>>,
  ): Promise<UserRecord>;
}

export interface SessionRepository {
  create(input: {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
    absoluteExpiresAt: Date;
  }): Promise<SessionRecord>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  findById(id: string): Promise<SessionRecord | null>;
  revoke(id: string, replacedById?: string | null): Promise<void>;
  revokeFamily(familyId: string): Promise<number>;
  revokeAllForUser(userId: string): Promise<number>;
}

export interface UserTokenRepository {
  create(input: {
    userId: string;
    kind: 'EMAIL_VERIFY' | 'PASSWORD_RESET';
    tokenHash: string;
    expiresAt: Date;
  }): Promise<UserTokenRecord>;
  findValid(kind: 'EMAIL_VERIFY' | 'PASSWORD_RESET', tokenHash: string): Promise<UserTokenRecord | null>;
  markUsed(id: string): Promise<void>;
}

export interface TenantRepository {
  create(input: { name: string; slug: string; currency: string }): Promise<TenantRecord>;
  findById(id: string): Promise<TenantRecord | null>;
  findBySlug(slug: string): Promise<TenantRecord | null>;
  listForUser(userId: string): Promise<TenantRecord[]>;
}

export interface MembershipRepository {
  create(input: { tenantId: string; userId: string; role: Role }): Promise<MembershipRecord>;
  find(tenantId: string, userId: string): Promise<MembershipRecord | null>;
  findById(id: string): Promise<MembershipRecord | null>;
  listByTenant(tenantId: string): Promise<MembershipRecord[]>;
  listByUser(userId: string): Promise<MembershipRecord[]>;
  update(id: string, patch: { role?: Role; status?: MembershipStatus }): Promise<MembershipRecord>;
  countActiveOwners(tenantId: string): Promise<number>;
}

export interface InvitationRepository {
  create(input: {
    tenantId: string;
    email: string;
    role: Role;
    tokenHash: string;
    invitedById: string;
    expiresAt: Date;
  }): Promise<InvitationRecord>;
  findByTokenHash(tokenHash: string): Promise<InvitationRecord | null>;
  markUsed(id: string): Promise<void>;
  listByTenant(tenantId: string): Promise<InvitationRecord[]>;
}

export interface CategoryRepository {
  create(input: { tenantId: string; name: string }): Promise<CategoryRecord>;
  findById(tenantId: string, id: string): Promise<CategoryRecord | null>;
  list(tenantId: string): Promise<CategoryRecord[]>;
}

export interface ProductRepository {
  create(input: {
    tenantId: string;
    sku: string;
    name: string;
    priceMinor: bigint;
    categoryId: string | null;
  }): Promise<ProductRecord>;
  findById(tenantId: string, id: string): Promise<ProductRecord | null>;
  findBySku(tenantId: string, sku: string): Promise<ProductRecord | null>;
  list(
    tenantId: string,
    filter: {
      q?: string;
      categoryId?: string;
      includeArchived?: boolean;
      limit: number;
      cursor?: string;
    },
  ): Promise<Page<ProductRecord>>;
  update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<ProductRecord, 'name' | 'priceMinor' | 'categoryId' | 'active' | 'archivedAt'>>,
  ): Promise<ProductRecord>;
}

export interface WarehouseRepository {
  create(input: { tenantId: string; code: string; name: string; isDefault: boolean }): Promise<WarehouseRecord>;
  findById(tenantId: string, id: string): Promise<WarehouseRecord | null>;
  findDefault(tenantId: string): Promise<WarehouseRecord | null>;
  list(tenantId: string): Promise<WarehouseRecord[]>;
}

export interface InventoryRepository {
  findRows(tenantId: string, keys: { warehouseId: string; productId: string }[]): Promise<InventoryRecord[]>;
  list(
    tenantId: string,
    filter: { productId?: string; lowStock?: boolean; limit: number; cursor?: string },
  ): Promise<Page<InventoryRecord>>;
  save(record: InventoryRecord): Promise<InventoryRecord>;
}

export interface StockMovementRepository {
  /**
   * A ledger row. `transferId` is optional because only warehouse transfers carry one; every
   * other movement leaves it null.
   */
  append(
    input: Omit<StockMovementRecord, 'id' | 'createdAt' | 'transferId'> & { transferId?: string | null },
  ): Promise<StockMovementRecord>;
  listByProduct(tenantId: string, productId: string, limit: number): Promise<StockMovementRecord[]>;
}

export interface ReservationRepository {
  createMany(
    inputs: Omit<ReservationRecord, 'id' | 'createdAt' | 'state' | 'closedAt'>[],
  ): Promise<ReservationRecord[]>;
  listForOrder(tenantId: string, orderId: string): Promise<ReservationRecord[]>;
  update(id: string, patch: { state: ReservationRecord['state']; closedAt: Date }): Promise<ReservationRecord>;
  listDue(now: Date, limit: number): Promise<ReservationRecord[]>;
}

export interface CustomerRepository {
  create(input: {
    tenantId: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    line1?: string | null;
    city?: string | null;
    country?: string | null;
  }): Promise<CustomerRecord>;
  findById(tenantId: string, id: string): Promise<CustomerRecord | null>;
  list(
    tenantId: string,
    filter: { q?: string; limit: number; cursor?: string },
  ): Promise<Page<CustomerRecord>>;
  update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<CustomerRecord, 'name' | 'email' | 'phone' | 'line1' | 'city' | 'country'>>,
  ): Promise<CustomerRecord>;
}

export interface OrderRepository {
  create(input: {
    order: Omit<OrderRecord, 'id' | 'items' | 'createdAt' | 'updatedAt' | 'version' | 'number'>;
    items: Omit<OrderItemRecord, 'id' | 'tenantId' | 'orderId'>[];
  }): Promise<OrderRecord>;
  findById(tenantId: string, id: string): Promise<OrderRecord | null>;
  list(
    tenantId: string,
    filter: {
      state?: OrderState;
      customerId?: string;
      from?: Date;
      to?: Date;
      limit: number;
      cursor?: string;
    },
  ): Promise<Page<OrderRecord>>;
  update(
    tenantId: string,
    id: string,
    patch: Partial<
      Pick<
        OrderRecord,
        | 'state'
        | 'version'
        | 'paidAt'
        | 'shippedAt'
        | 'deliveredAt'
        | 'closedAt'
        | 'expiresAt'
        | 'subtotalMinor'
        | 'discountMinor'
        | 'discountCode'
        | 'totalMinor'
      >
    >,
  ): Promise<OrderRecord>;
}

export interface PaymentRepository {
  create(input: {
    tenantId: string;
    orderId: string;
    provider: string;
    providerAccount: string;
    externalId: string | null;
    providerTransactionId?: string | null;
    amountMinor: bigint;
    currency: string;
    status: PaymentStatus;
    attemptNo: number;
    failureCode?: string | null;
  }): Promise<PaymentRecord>;
  findById(tenantId: string, id: string): Promise<PaymentRecord | null>;
  findByExternalId(
    provider: string,
    providerAccount: string,
    externalId: string,
  ): Promise<PaymentRecord | null>;
  listByOrder(tenantId: string, orderId: string): Promise<PaymentRecord[]>;
  findActiveByOrder(tenantId: string, orderId: string): Promise<PaymentRecord | null>;
  update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<PaymentRecord, 'status' | 'externalId' | 'providerTransactionId' | 'failureCode'>>,
  ): Promise<PaymentRecord>;
}

export interface MfaRepository {
  findByUser(userId: string): Promise<MfaRecord | null>;
  upsert(userId: string, secretCiphertext: string): Promise<MfaRecord>;
  confirm(userId: string): Promise<MfaRecord>;
  delete(userId: string): Promise<void>;
}

export interface RecoveryCodeRepository {
  replaceAll(userId: string, codeHashes: readonly string[]): Promise<void>;
  listByUser(userId: string): Promise<RecoveryCodeRecord[]>;
  markUsed(id: string): Promise<void>;
}

export interface RefundRepository {
  create(input: {
    tenantId: string;
    paymentId: string;
    externalId: string | null;
    amountMinor: bigint;
    currency: string;
    status: RefundStatus;
    reason: string | null;
  }): Promise<RefundRecord>;
  findById(tenantId: string, id: string): Promise<RefundRecord | null>;
  listByPayment(tenantId: string, paymentId: string): Promise<RefundRecord[]>;
  update(tenantId: string, id: string, patch: Partial<Pick<RefundRecord, 'status' | 'externalId'>>): Promise<RefundRecord>;
}

export interface ShipmentRepository {
  create(input: {
    tenantId: string;
    orderId: string;
    carrier: string;
    trackingRef: string;
    status: ShipmentStatus;
  }): Promise<ShipmentRecord>;
  findByOrder(tenantId: string, orderId: string): Promise<ShipmentRecord | null>;
  update(tenantId: string, id: string, patch: Partial<Pick<ShipmentRecord, 'status'>>): Promise<ShipmentRecord>;
}

export interface WebhookRepository {
  record(input: {
    tenantId: string | null;
    provider: string;
    providerAccount: string;
    eventId: string;
    eventType: string;
    payload: unknown;
    signatureValid: boolean;
  }): Promise<{ record: WebhookEventRecord; duplicate: boolean }>;
  findById(id: string): Promise<WebhookEventRecord | null>;
  markProcessing(id: string): Promise<void>;
  markProcessed(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  listUnprocessed(limit: number): Promise<WebhookEventRecord[]>;
}

export interface IdempotencyRepository {
  find(
    tenantId: string,
    actorId: string,
    operation: string,
    key: string,
  ): Promise<IdempotencyRecord | null>;
  create(input: {
    tenantId: string;
    actorId: string;
    operation: string;
    key: string;
    requestHash: string;
    expiresAt: Date;
  }): Promise<IdempotencyRecord>;
  complete(id: string, responseRef: string): Promise<void>;
}

export interface OutboxRepository {
  append(input: {
    tenantId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: unknown;
  }): Promise<OutboxRecord>;
  claimDue(now: Date, limit: number): Promise<OutboxRecord[]>;
  markDispatched(id: string): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void>;
  findById(id: string): Promise<OutboxRecord | null>;
}

export interface AuditRepository {
  append(input: Omit<AuditRecord, 'id' | 'createdAt'>): Promise<AuditRecord>;
  list(
    tenantId: string,
    filter: { action?: string; entityType?: string; limit: number; cursor?: string },
  ): Promise<Page<AuditRecord>>;
}

export interface NotificationRepository {
  create(input: {
    tenantId: string;
    recipientId: string;
    eventId: string;
    channel: string;
  }): Promise<{ record: NotificationRecord; duplicate: boolean }>;
  markSent(id: string): Promise<void>;
  listPending(limit: number): Promise<NotificationRecord[]>;
}

/** One captured payment, with the order it paid, for the reporting queries. */
export interface ReportPaymentLine {
  readonly paymentId: string;
  readonly orderId: string;
  readonly customerId: string;
  readonly amountMinor: bigint;
  readonly createdAt: Date;
}

/**
 * One successful refund. `createdAt` is the capture date of the payment it reverses, so a refund
 * lands on the day the money came in and the daily series stays a net figure.
 */
export interface ReportRefundLine {
  readonly paymentId: string;
  readonly amountMinor: bigint;
  readonly createdAt: Date;
}

export interface ReportSoldLine {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly quantity: number;
  readonly revenueMinor: bigint;
}

export interface ReportOrderLines {
  readonly orderId: string;
  readonly customerId: string;
  readonly discountMinor: bigint;
  readonly items: readonly ReportSoldLine[];
}

export interface ReportInventoryValue {
  readonly units: number;
  readonly valueMinor: bigint;
  readonly lowStockCount: number;
}

/**
 * Aggregate reads for reporting. These exist so a report is a fixed number of queries instead of
 * one per order: the first version of the sales report paged every order and then fetched its
 * payments and refunds one row at a time, which is fine for a demo tenant and unusable for a
 * shop with a year of orders. Every method filters on tenant, so row level security still applies.
 *
 * The range is half-open: `from <= createdAt < to`. Reporting periods that share a boundary must
 * not count the same order twice.
 */
export interface ReportingRepository {
  /** Captured payments whose order was placed in the range. Failed and pending never appear. */
  capturedPayments(tenantId: string, from: Date, to: Date): Promise<ReportPaymentLine[]>;
  /** Successful refunds against payments whose order was placed in the range. */
  succeededRefunds(tenantId: string, from: Date, to: Date): Promise<ReportRefundLine[]>;
  /** Orders in the range that have at least one captured payment, with their line items. */
  paidOrders(tenantId: string, from: Date, to: Date): Promise<ReportOrderLines[]>;
  /** Stock on hand at the current selling price, plus how many rows are at or below the low-stock mark. */
  inventoryValue(tenantId: string): Promise<ReportInventoryValue>;
}

export interface DiscountUsage {
  /** Redemptions on live orders: everything except CANCELLED and EXPIRED. */
  readonly total: number;
  /** The same count, per customer. */
  readonly byCustomer: ReadonlyMap<string, number>;
}

export interface DiscountRepository {
  create(input: {
    tenantId: string;
    code: string;
    normalizedCode: string;
    kind: 'PERCENTAGE' | 'FIXED_AMOUNT';
    percentBp: number | null;
    amountMinor: bigint | null;
    currency: string;
    startsAt: Date | null;
    endsAt: Date | null;
    minOrderMinor: bigint | null;
    usageLimit: number | null;
    perCustomerLimit: number | null;
    active: boolean;
    createdById: string | null;
  }): Promise<DiscountRecord>;
  findById(tenantId: string, id: string): Promise<DiscountRecord | null>;
  findByCode(tenantId: string, normalizedCode: string): Promise<DiscountRecord | null>;
  /**
   * Reads the row and holds it for the rest of the transaction, so two orders created at the same
   * moment cannot both pass a usage-limit check and then both redeem the last use.
   */
  lockByCode(tenantId: string, normalizedCode: string): Promise<DiscountRecord | null>;
  list(
    tenantId: string,
    filter: { active?: boolean; limit: number; cursor?: string },
  ): Promise<Page<DiscountRecord>>;
  update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<DiscountRecord, 'active' | 'endsAt' | 'usageLimit' | 'perCustomerLimit' | 'minOrderMinor'>>,
  ): Promise<DiscountRecord>;
  usage(tenantId: string, discountId: string): Promise<DiscountUsage>;
  redeem(input: {
    tenantId: string;
    discountId: string;
    orderId: string;
    customerId: string;
    amountMinor: bigint;
  }): Promise<DiscountRedemptionRecord>;
  redemptionForOrder(tenantId: string, orderId: string): Promise<DiscountRedemptionRecord | null>;
  /** Redemptions on live orders for several codes at once, for the management list. */
  usageForCodes(tenantId: string, discountIds: readonly string[]): Promise<Map<string, number>>;
}

export interface Repositories {
  users: UserRepository;
  sessions: SessionRepository;
  tokens: UserTokenRepository;
  tenants: TenantRepository;
  memberships: MembershipRepository;
  invitations: InvitationRepository;
  categories: CategoryRepository;
  products: ProductRepository;
  warehouses: WarehouseRepository;
  inventory: InventoryRepository;
  movements: StockMovementRepository;
  reservations: ReservationRepository;
  customers: CustomerRepository;
  orders: OrderRepository;
  payments: PaymentRepository;
  refunds: RefundRepository;
  reporting: ReportingRepository;
  discounts: DiscountRepository;
  shipments: ShipmentRepository;
  webhooks: WebhookRepository;
  idempotency: IdempotencyRepository;
  outbox: OutboxRepository;
  audit: AuditRepository;
  notifications: NotificationRepository;
  mfa: MfaRepository;
  recoveryCodes: RecoveryCodeRepository;
}

export interface TransactionOptions {
  /** Tenant whose rows this transaction may touch. Sets the row level security context. */
  readonly tenantId?: string;
  /**
   * Cross-tenant work (the outbox relay, the payment webhook) that legitimately spans tenants.
   * Explicit and auditable rather than implied by running as the owner role.
   */
  readonly system?: boolean;
}

export interface Store {
  readonly repos: Repositories;
  /**
   * Run fn inside one transaction: every write is all-or-nothing. The PostgreSQL store maps
   * this to an interactive transaction, sets the RLS context from the options, and takes
   * SELECT ... FOR UPDATE on the rows it touches; the in-memory store snapshots and restores.
   */
  transaction<T>(fn: (repos: Repositories) => Promise<T>, options?: TransactionOptions): Promise<T>;
}
