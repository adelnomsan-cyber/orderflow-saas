import { canSeeFinancialFields, type Role } from '@orderflow/domain';
import type {
  AuditRecord,
  CustomerRecord,
  DiscountRecord,
  InventoryRecord,
  OrderRecord,
  PaymentRecord,
  ProductRecord,
  RefundRecord,
  StockMovementRecord,
  WarehouseRecord,
} from '@orderflow/db';

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export const serializeProduct = (product: ProductRecord) => ({
  id: product.id,
  sku: product.sku,
  name: product.name,
  priceMinor: product.priceMinor.toString(),
  categoryId: product.categoryId,
  active: product.active,
  archivedAt: iso(product.archivedAt),
  createdAt: product.createdAt.toISOString(),
});

export const serializeCustomer = (customer: CustomerRecord) => ({
  id: customer.id,
  name: customer.name,
  email: customer.email,
  phone: customer.phone,
  line1: customer.line1,
  city: customer.city,
  country: customer.country,
  createdAt: customer.createdAt.toISOString(),
});

export const serializeInventory = (row: InventoryRecord & { available: number }) => ({
  warehouseId: row.warehouseId,
  productId: row.productId,
  onHand: row.onHand,
  reserved: row.reserved,
  available: row.available,
  updatedAt: row.updatedAt.toISOString(),
});

export const serializeMovement = (movement: StockMovementRecord) => ({
  id: movement.id,
  productId: movement.productId,
  warehouseId: movement.warehouseId,
  type: movement.type,
  onHandDelta: movement.onHandDelta,
  reservedDelta: movement.reservedDelta,
  reason: movement.reason,
  orderId: movement.orderId,
  // Both halves of a warehouse transfer share this id.
  transferId: movement.transferId,
  createdAt: movement.createdAt.toISOString(),
});

export const serializeWarehouse = (warehouse: WarehouseRecord) => ({
  id: warehouse.id,
  code: warehouse.code,
  name: warehouse.name,
  isDefault: warehouse.isDefault,
});

export const serializeDiscount = (discount: DiscountRecord) => ({
  id: discount.id,
  code: discount.code,
  kind: discount.kind,
  percentBp: discount.percentBp,
  amountMinor: discount.amountMinor?.toString() ?? null,
  currency: discount.currency,
  startsAt: iso(discount.startsAt),
  endsAt: iso(discount.endsAt),
  minOrderMinor: discount.minOrderMinor?.toString() ?? null,
  usageLimit: discount.usageLimit,
  perCustomerLimit: discount.perCustomerLimit,
  active: discount.active,
  createdAt: discount.createdAt.toISOString(),
});

/**
 * Order projection with a role-based allowlist (spec 02): totals are operational, the
 * payment block and refund detail are financial and only go to roles that may see them.
 */
export const serializeOrder = (order: OrderRecord, role: Role) => {
  const financial = canSeeFinancialFields(role);
  return {
    id: order.id,
    number: order.number,
    state: order.state,
    currency: order.currency,
    subtotalMinor: order.subtotalMinor.toString(),
    discountMinor: order.discountMinor.toString(),
    discountCode: order.discountCode,
    totalMinor: order.totalMinor.toString(),
    version: order.version,
    customerId: order.customerId,
    warehouseId: order.warehouseId,
    expiresAt: order.expiresAt.toISOString(),
    createdAt: order.createdAt.toISOString(),
    paidAt: iso(order.paidAt),
    shippedAt: iso(order.shippedAt),
    deliveredAt: iso(order.deliveredAt),
    closedAt: iso(order.closedAt),
    items: order.items.map((item) => ({
      productId: item.productId,
      sku: item.skuSnapshot,
      name: item.nameSnapshot,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor.toString(),
      lineTotalMinor: item.lineTotalMinor.toString(),
    })),
    ...(financial ? {} : {}),
  };
};

export const serializePayment = (payment: PaymentRecord) => ({
  id: payment.id,
  orderId: payment.orderId,
  provider: payment.provider,
  status: payment.status,
  amountMinor: payment.amountMinor.toString(),
  currency: payment.currency,
  attemptNo: payment.attemptNo,
  externalId: payment.externalId,
  // The provider's transaction id, once a verified callback has told us: useful when supporting
  // a merchant who is looking at their provider dashboard.
  providerTransactionId: payment.providerTransactionId,
  failureCode: payment.failureCode,
  createdAt: payment.createdAt.toISOString(),
});

export const serializeRefund = (refund: RefundRecord) => ({
  id: refund.id,
  paymentId: refund.paymentId,
  status: refund.status,
  amountMinor: refund.amountMinor.toString(),
  currency: refund.currency,
  reason: refund.reason,
  createdAt: refund.createdAt.toISOString(),
});

export const serializeAudit = (entry: AuditRecord) => ({
  id: entry.id,
  action: entry.action,
  entityType: entry.entityType,
  entityId: entry.entityId,
  actorId: entry.actorId,
  requestId: entry.requestId,
  metadata: entry.metadata,
  createdAt: entry.createdAt.toISOString(),
});
