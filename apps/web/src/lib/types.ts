export type Role = 'OWNER' | 'MANAGER' | 'STAFF' | 'VIEWER';

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  currency: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  priceMinor: string;
  categoryId: string | null;
  active: boolean;
  archivedAt: string | null;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
}

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
}

export interface InventoryRow {
  warehouseId: string;
  productId: string;
  onHand: number;
  reserved: number;
  available: number;
}

export type OrderState =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface OrderItem {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPriceMinor: string;
  lineTotalMinor: string;
}

export interface Discount {
  id: string;
  code: string;
  kind: 'PERCENTAGE' | 'FIXED_AMOUNT';
  percentBp: number | null;
  amountMinor: string | null;
  currency: string;
  startsAt: string | null;
  endsAt: string | null;
  minOrderMinor: string | null;
  usageLimit: number | null;
  perCustomerLimit: number | null;
  active: boolean;
  createdAt: string;
  usage: number;
}

export interface Order {
  id: string;
  number: number;
  state: OrderState;
  currency: string;
  subtotalMinor: string;
  discountMinor: string;
  discountCode: string | null;
  totalMinor: string;
  version: number;
  customerId: string;
  warehouseId: string;
  expiresAt: string;
  createdAt: string;
  paidAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  items: OrderItem[];
}

export interface Payment {
  id: string;
  orderId: string;
  provider: string;
  status: 'PENDING' | 'REQUIRES_ACTION' | 'CAPTURED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';
  amountMinor: string;
  currency: string;
  attemptNo: number;
  failureCode: string | null;
  createdAt: string;
}

export interface Member {
  id: string;
  userId: string;
  email: string | null;
  displayName: string | null;
  role: Role;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  requestId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface Dashboard {
  orders: { total: number; byState: Record<string, number>; nextCursor: string | null };
  lowStock: { productId: string; warehouseId: string; available: number }[];
  revenueVisible: boolean;
}

export interface SalesReport {
  currency: string;
  capturedMinor: string;
  refundedMinor: string;
  netMinor: string;
  ordersPaid: number;
  daily: { date: string; netMinor: string }[];
}

export interface AnalyticsReport {
  from: string;
  to: string;
  currency: string;
  revenue: {
    capturedMinor: string;
    refundedMinor: string;
    netMinor: string;
    ordersPaid: number;
    averageOrderMinor: string | null;
    refundRatePct: number | null;
    netChangePct: number | null;
  };
  daily: { date: string; amountMinor: string }[];
  topProducts: { productId: string; sku: string; name: string; unitsSold: number; revenueMinor: string }[];
  customers: { customers: number; repeat: number; ratePct: number | null };
  stock: { units: number; valueMinor: string; lowStockCount: number };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
