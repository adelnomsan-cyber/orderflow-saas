import {
  aggregateLines,
  assertCan,
  assertReservationPlan,
  assertTransition,
  assertVersion,
  consumeStock,
  lineTotalMinor,
  movementForRelease,
  movementForReservation,
  movementForShipment,
  notFound,
  planReservation,
  releaseStock,
  reservationExpiresAt,
  reserveStock,
  sumMinor,
  type OrderState,
  type StockEffect,
} from '@orderflow/domain';
import type { OrderRecord, Page, Repositories } from '@orderflow/db';
import type { AppConfig } from '../../config/env';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';
import type { ShippingProvider } from '../shipping/shipping-provider';

export interface CreateOrderInput {
  readonly customerId: string;
  readonly warehouseId?: string;
  readonly items: readonly { productId: string; quantity: number }[];
}

/**
 * Order use cases (FR-05, spec 06). Every state change goes through the domain state
 * machine and applies its stock effect inside the same transaction, so an order row and
 * its reservation/ledger rows can never disagree.
 */
export class OrderService {
  constructor(
    private readonly config: AppConfig,
    private readonly shipping: ShippingProvider,
  ) {}

  async create(repos: Repositories, ctx: TenantContext, input: CreateOrderInput): Promise<OrderRecord> {
    assertCan(ctx.role, 'orders.write');
    const customer = await repos.customers.findById(ctx.tenantId, input.customerId);
    if (!customer) throw notFound('Customer not found');

    const warehouse = input.warehouseId
      ? await repos.warehouses.findById(ctx.tenantId, input.warehouseId)
      : await repos.warehouses.findDefault(ctx.tenantId);
    if (!warehouse) throw notFound('Warehouse not found');

    const lines = aggregateLines(
      input.items.map((item) => ({
        tenantId: ctx.tenantId,
        warehouseId: warehouse.id,
        productId: item.productId,
        quantity: item.quantity,
      })),
    );

    const products = new Map<string, { sku: string; name: string; priceMinor: bigint }>();
    for (const line of lines) {
      const product = await repos.products.findById(ctx.tenantId, line.productId);
      if (!product || !product.active || product.archivedAt) {
        throw notFound('Product is not available for sale');
      }
      products.set(line.productId, { sku: product.sku, name: product.name, priceMinor: product.priceMinor });
    }

    // Rows are read inside the transaction; the PostgreSQL adapter selects them FOR UPDATE
    // in this same deterministic key order, which is what makes the last-unit race safe.
    const stockRows = await repos.inventory.findRows(
      ctx.tenantId,
      lines.map((line) => ({ warehouseId: line.warehouseId, productId: line.productId })),
    );
    const allocations = assertReservationPlan(planReservation(lines, stockRows));

    const items = allocations.map((allocation) => {
      const product = products.get(allocation.key.productId);
      if (!product) throw notFound('Product is not available for sale');
      return {
        productId: allocation.key.productId,
        quantity: allocation.quantity,
        skuSnapshot: product.sku,
        nameSnapshot: product.name,
        unitPriceMinor: product.priceMinor,
        lineTotalMinor: lineTotalMinor(product.priceMinor, allocation.quantity),
      };
    });
    const totalMinor = sumMinor(items.map((item) => item.lineTotalMinor));
    const now = new Date();
    const expiresAt = reservationExpiresAt(now, this.config.RESERVATION_TTL_SECONDS);

    const order = await repos.orders.create({
      order: {
        tenantId: ctx.tenantId,
        customerId: input.customerId,
        warehouseId: warehouse.id,
        state: 'PENDING_PAYMENT',
        currency: ctx.tenantCurrency,
        totalMinor,
        placedById: ctx.actorId,
        expiresAt,
        paidAt: null,
        shippedAt: null,
        deliveredAt: null,
        closedAt: null,
      },
      items,
    });

    for (const allocation of allocations) {
      await repos.inventory.save(reserveStock(allocation.row, allocation.quantity));
      const movement = movementForReservation(allocation.quantity);
      await repos.movements.append({
        tenantId: ctx.tenantId,
        productId: allocation.key.productId,
        warehouseId: allocation.key.warehouseId,
        type: movement.type,
        onHandDelta: movement.onHandDelta,
        reservedDelta: movement.reservedDelta,
        reason: movement.reason,
        actorId: ctx.actorId,
        orderId: order.id,
        requestId: ctx.requestId,
      });
    }
    await repos.reservations.createMany(
      allocations.map((allocation) => ({
        tenantId: ctx.tenantId,
        orderId: order.id,
        productId: allocation.key.productId,
        warehouseId: allocation.key.warehouseId,
        quantity: allocation.quantity,
        expiresAt,
      })),
    );
    await repos.outbox.append({
      tenantId: ctx.tenantId,
      eventType: 'order.created',
      aggregateType: 'order',
      aggregateId: order.id,
      payload: { orderId: order.id, totalMinor: totalMinor.toString(), currency: order.currency },
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'order.create',
      entityType: 'order',
      entityId: order.id,
      requestId: ctx.requestId,
      metadata: { totalMinor: totalMinor.toString(), items: items.length },
    });
    return order;
  }

  async get(repos: Repositories, ctx: TenantContext, id: string): Promise<OrderRecord> {
    const order = await repos.orders.findById(ctx.tenantId, id);
    if (!order) throw notFound('Order not found');
    return order;
  }

  list(
    repos: Repositories,
    ctx: TenantContext,
    filter: { state?: OrderState; customerId?: string; from?: Date; to?: Date; limit: number; cursor?: string },
  ): Promise<Page<OrderRecord>> {
    return repos.orders.list(ctx.tenantId, filter);
  }

  async transition(
    repos: Repositories,
    ctx: TenantContext,
    orderId: string,
    target: OrderState,
    options: { expectedVersion?: number; viaRefundWorkflow?: boolean; verifiedCapture?: boolean } = {},
  ): Promise<OrderRecord> {
    if (target === 'CANCELLED' || target === 'EXPIRED') assertCan(ctx.role, 'orders.write');
    if (target === 'PROCESSING' || target === 'SHIPPED' || target === 'DELIVERED') {
      assertCan(ctx.role, 'orders.fulfill');
    }
    const order = await this.get(repos, ctx, orderId);
    assertVersion(options.expectedVersion, order.version);
    const effect = assertTransition(order.state, target, {
      verifiedCapture: options.verifiedCapture,
      viaRefundWorkflow: options.viaRefundWorkflow,
    });
    const now = new Date();
    await this.applyStockEffect(repos, ctx, order, effect, target);
    const patch: Parameters<Repositories['orders']['update']>[2] = {
      state: target,
      version: order.version + 1,
    };
    if (target === 'PAID') patch.paidAt = now;
    if (target === 'SHIPPED') patch.shippedAt = now;
    if (target === 'DELIVERED') patch.deliveredAt = now;
    if (target === 'CANCELLED' || target === 'EXPIRED' || target === 'DELIVERED') patch.closedAt = now;
    const updated = await repos.orders.update(ctx.tenantId, order.id, patch);
    await repos.outbox.append({
      tenantId: ctx.tenantId,
      eventType: `order.${target.toLowerCase()}`,
      aggregateType: 'order',
      aggregateId: order.id,
      payload: { orderId: order.id, from: order.state, to: target },
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: AUDIT_ACTION[target] ?? 'order.create',
      entityType: 'order',
      entityId: order.id,
      requestId: ctx.requestId,
      metadata: { from: order.state, to: target, stockEffect: effect },
    });
    return updated;
  }

  private async applyStockEffect(
    repos: Repositories,
    ctx: TenantContext,
    order: OrderRecord,
    effect: StockEffect,
    target: OrderState,
  ): Promise<void> {
    if (effect === 'NONE') return;
    const reservations = await repos.reservations.listForOrder(ctx.tenantId, order.id);
    const active = reservations.filter((reservation) => reservation.state === 'ACTIVE');
    for (const reservation of active) {
      const [row] = await repos.inventory.findRows(ctx.tenantId, [
        { warehouseId: reservation.warehouseId, productId: reservation.productId },
      ]);
      if (!row) throw notFound('Inventory row missing for an active reservation');
      const now = new Date();
      if (effect === 'RELEASE_RESERVATION') {
        await repos.inventory.save(releaseStock(row, reservation.quantity));
        const movement = movementForRelease(reservation.quantity, `order ${target.toLowerCase()}`);
        await repos.movements.append({
          tenantId: ctx.tenantId,
          productId: reservation.productId,
          warehouseId: reservation.warehouseId,
          type: movement.type,
          onHandDelta: movement.onHandDelta,
          reservedDelta: movement.reservedDelta,
          reason: movement.reason,
          actorId: ctx.actorId,
          orderId: order.id,
          requestId: ctx.requestId,
        });
        await repos.reservations.update(reservation.id, { state: 'RELEASED', closedAt: now });
      } else {
        await repos.inventory.save(consumeStock(row, reservation.quantity));
        const movement = movementForShipment(reservation.quantity);
        await repos.movements.append({
          tenantId: ctx.tenantId,
          productId: reservation.productId,
          warehouseId: reservation.warehouseId,
          type: movement.type,
          onHandDelta: movement.onHandDelta,
          reservedDelta: movement.reservedDelta,
          reason: movement.reason,
          actorId: ctx.actorId,
          orderId: order.id,
          requestId: ctx.requestId,
        });
        await repos.reservations.update(reservation.id, { state: 'CONSUMED', closedAt: now });
      }
    }
    if (target === 'SHIPPED') {
      const shipment = await this.shipping.createShipment({ orderId: order.id, reference: order.id.slice(0, 8) });
      await repos.shipments.create({
        tenantId: ctx.tenantId,
        orderId: order.id,
        carrier: shipment.carrier,
        trackingRef: shipment.trackingRef,
        status: shipment.status,
      });
    }
  }
}

const AUDIT_ACTION: Record<string, 'order.cancel' | 'order.process' | 'order.ship' | 'order.deliver'> = {
  CANCELLED: 'order.cancel',
  PROCESSING: 'order.process',
  SHIPPED: 'order.ship',
  DELIVERED: 'order.deliver',
};
