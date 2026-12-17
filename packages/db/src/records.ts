/**
 * Persistence records: plain data, no Prisma types, no Express. The service layer works
 * against these, so the same services run on the in-memory store (tests, demo) and on
 * PostgreSQL through Prisma.
 */
export type Role = 'OWNER' | 'MANAGER' | 'STAFF' | 'VIEWER';
export type MembershipStatus = 'ACTIVE' | 'SUSPENDED';
export type UserStatus = 'ACTIVE' | 'DISABLED';
export type OrderState =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'EXPIRED';
export type ReservationState = 'ACTIVE' | 'CONSUMED' | 'RELEASED';
export type PaymentStatus = 'PENDING' | 'REQUIRES_ACTION' | 'CAPTURED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';
export type RefundStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
export type ShipmentStatus = 'PENDING' | 'IN_TRANSIT' | 'DELIVERED' | 'CANCELLED';
export type StockMovementType =
  | 'RECEIPT'
  | 'ADJUSTMENT'
  | 'RESERVATION'
  | 'RELEASE'
  | 'SHIPMENT'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN';

export interface UserRecord {
  id: string;
  email: string;
  normalizedEmail: string;
  passwordHash: string;
  displayName: string;
  preferences: UserPreferences;
  status: UserStatus;
  verifiedAt: Date | null;
  createdAt: Date;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
}

export interface UserTokenRecord {
  id: string;
  userId: string;
  kind: 'EMAIL_VERIFY' | 'PASSWORD_RESET';
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  currency: string;
  createdAt: Date;
}

export interface MembershipRecord {
  id: string;
  tenantId: string;
  userId: string;
  role: Role;
  status: MembershipStatus;
  createdAt: Date;
}

export interface InvitationRecord {
  id: string;
  tenantId: string;
  email: string;
  role: Role;
  tokenHash: string;
  invitedById: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface CategoryRecord {
  id: string;
  tenantId: string;
  name: string;
}

export interface ProductRecord {
  id: string;
  tenantId: string;
  categoryId: string | null;
  sku: string;
  name: string;
  priceMinor: bigint;
  active: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WarehouseRecord {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  isDefault: boolean;
  createdAt: Date;
}

export interface InventoryRecord {
  tenantId: string;
  warehouseId: string;
  productId: string;
  onHand: number;
  reserved: number;
  updatedAt: Date;
}

export interface StockMovementRecord {
  id: string;
  tenantId: string;
  productId: string;
  warehouseId: string;
  type: StockMovementType;
  onHandDelta: number;
  reservedDelta: number;
  reason: string;
  actorId: string | null;
  orderId: string | null;
  transferId: string | null;
  requestId: string | null;
  createdAt: Date;
}

export interface ReservationRecord {
  id: string;
  tenantId: string;
  orderId: string;
  productId: string;
  warehouseId: string;
  quantity: number;
  state: ReservationState;
  expiresAt: Date;
  createdAt: Date;
  closedAt: Date | null;
}

export interface CustomerRecord {
  id: string;
  tenantId: string;
  name: string;
  email: string | null;
  phone: string | null;
  line1: string | null;
  city: string | null;
  country: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderItemRecord {
  id: string;
  tenantId: string;
  orderId: string;
  productId: string;
  quantity: number;
  skuSnapshot: string;
  nameSnapshot: string;
  unitPriceMinor: bigint;
  lineTotalMinor: bigint;
}

export interface DiscountRecord {
  id: string;
  tenantId: string;
  /** As the person typed it, for display. */
  code: string;
  /** Upper-cased and trimmed; the unique key and the lookup key. */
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
  createdAt: Date;
  updatedAt: Date;
}

export interface DiscountRedemptionRecord {
  id: string;
  tenantId: string;
  discountId: string;
  orderId: string;
  customerId: string;
  amountMinor: bigint;
  createdAt: Date;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  customerId: string;
  warehouseId: string;
  number: number;
  state: OrderState;
  currency: string;
  /** Sum of the line totals, before any discount. */
  subtotalMinor: bigint;
  /** What the discount took off this order; 0 when none was applied. */
  discountMinor: bigint;
  /** The code as it was at the time of the order, so a later edit cannot rewrite history. */
  discountCode: string | null;
  /** subtotalMinor - discountMinor: what the customer owes. */
  totalMinor: bigint;
  version: number;
  placedById: string;
  expiresAt: Date;
  paidAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  items: OrderItemRecord[];
}

export interface PaymentRecord {
  id: string;
  tenantId: string;
  orderId: string;
  provider: string;
  providerAccount: string;
  externalId: string | null;
  providerTransactionId: string | null;
  amountMinor: bigint;
  currency: string;
  status: PaymentStatus;
  attemptNo: number;
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Interface preferences. Unknown keys are preserved so a newer client cannot lose them. */
export interface UserPreferences {
  theme?: 'light' | 'dark';
  language?: 'en' | 'ar';
  [key: string]: unknown;
}

export interface MfaRecord {
  userId: string;
  secretCiphertext: string;
  confirmedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecoveryCodeRecord {
  id: string;
  userId: string;
  codeHash: string;
  usedAt: Date | null;
  createdAt: Date;
}

export interface RefundRecord {
  id: string;
  tenantId: string;
  paymentId: string;
  externalId: string | null;
  amountMinor: bigint;
  currency: string;
  status: RefundStatus;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShipmentRecord {
  id: string;
  tenantId: string;
  orderId: string;
  carrier: string;
  trackingRef: string;
  status: ShipmentStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookEventRecord {
  id: string;
  tenantId: string | null;
  provider: string;
  providerAccount: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  signatureValid: boolean;
  processingStatus: 'RECEIVED' | 'PROCESSING' | 'PROCESSED' | 'FAILED';
  attempts: number;
  receivedAt: Date;
  processedAt: Date | null;
  lastError: string | null;
}

export interface IdempotencyRecord {
  id: string;
  tenantId: string;
  actorId: string;
  operation: string;
  key: string;
  requestHash: string;
  state: 'PENDING' | 'COMPLETED';
  responseRef: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface OutboxRecord {
  id: string;
  tenantId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
  status: 'PENDING' | 'DISPATCHED' | 'FAILED';
  attempts: number;
  nextAttemptAt: Date;
  dispatchedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
}

export interface NotificationRecord {
  id: string;
  tenantId: string;
  recipientId: string;
  eventId: string;
  channel: string;
  state: 'PENDING' | 'SENT' | 'FAILED';
  sentAt: Date | null;
  createdAt: Date;
}

export interface AuditRecord {
  id: string;
  tenantId: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  requestId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}
