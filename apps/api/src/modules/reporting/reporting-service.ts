import {
  allocateDiscount,
  assertCan,
  averageOrderMinor,
  canSeeFinancialFields,
  dailySeries,
  percentChange,
  refundRate,
  repeatCustomers,
  topProducts,
  type MoneyLine,
  type SoldLine,
} from '@orderflow/domain';
import type { Page, Repositories } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { serializeAudit } from '../../core/serializers';

export interface SalesReport {
  readonly from: string;
  readonly to: string;
  readonly currency: string;
  readonly capturedMinor: string;
  readonly refundedMinor: string;
  /** Discounts granted on the paid orders in the range: captured + this is what was charged gross. */
  readonly discountMinor: string;
  readonly netMinor: string;
  readonly ordersPaid: number;
  readonly daily: readonly { date: string; netMinor: string }[];
}

export interface AnalyticsReport {
  readonly from: string;
  readonly to: string;
  readonly currency: string;
  readonly revenue: {
    readonly capturedMinor: string;
    readonly refundedMinor: string;
    /** Discounts granted on the paid orders in the range. */
    readonly discountMinor: string;
    readonly netMinor: string;
    readonly ordersPaid: number;
    readonly averageOrderMinor: string | null;
    readonly refundRatePct: number | null;
    readonly netChangePct: number | null;
  };
  readonly daily: readonly { date: string; amountMinor: string }[];
  readonly topProducts: readonly { productId: string; sku: string; name: string; unitsSold: number; revenueMinor: string }[];
  readonly customers: { customers: number; repeat: number; ratePct: number | null };
  readonly stock: { units: number; valueMinor: string; lowStockCount: number };
}

/**
 * Reporting (FR-07, AC-12): revenue is captured payments minus successful refunds for the
 * tenant and date range. Failed or pending payments never count.
 */
export class ReportingService {
  async sales(repos: Repositories, ctx: TenantContext, from: Date, to: Date): Promise<SalesReport> {
    assertCan(ctx.role, 'reports.financial.read');
    const { capturedMinor, refundedMinor, discountMinor, ordersPaid, money } = await this.period(
      repos,
      ctx.tenantId,
      from,
      to,
    );
    const daily = new Map<string, bigint>();
    for (const line of money) {
      const day = line.date.slice(0, 10);
      daily.set(day, (daily.get(day) ?? 0n) + line.amountMinor);
    }
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      currency: ctx.tenantCurrency,
      capturedMinor: capturedMinor.toString(),
      refundedMinor: refundedMinor.toString(),
      discountMinor: discountMinor.toString(),
      netMinor: (capturedMinor - refundedMinor).toString(),
      ordersPaid,
      daily: [...daily.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, net]) => ({ date, netMinor: net.toString() })),
    };
  }

  /**
   * One period's money, from the aggregate reporting queries: captured payments less successful
   * refunds, the number of orders that were actually paid, and the individual money lines a daily
   * series is built from. Both reports share it, so they can never disagree about revenue.
   */
  private async period(repos: Repositories, tenantId: string, from: Date, to: Date) {
    const [captured, refunds, paidOrders] = await Promise.all([
      repos.reporting.capturedPayments(tenantId, from, to),
      repos.reporting.succeededRefunds(tenantId, from, to),
      repos.reporting.paidOrders(tenantId, from, to),
    ]);
    let capturedMinor = 0n;
    let refundedMinor = 0n;
    const money: MoneyLine[] = [];
    for (const payment of captured) {
      capturedMinor += payment.amountMinor;
      money.push({ date: payment.createdAt.toISOString(), amountMinor: payment.amountMinor });
    }
    for (const refund of refunds) {
      refundedMinor += refund.amountMinor;
      money.push({ date: refund.createdAt.toISOString(), amountMinor: -refund.amountMinor });
    }
    const perCustomer = new Map<string, number>();
    const sold: SoldLine[] = [];
    let discountMinor = 0n;
    for (const order of paidOrders) {
      perCustomer.set(order.customerId, (perCustomer.get(order.customerId) ?? 0) + 1);
      discountMinor += order.discountMinor;
      // Product revenue is what was actually paid for the line, so an order-level discount is
      // spread across its lines by largest remainder. Summed back up, the lines equal the money
      // that was captured, which is the check that keeps the two reports agreeing.
      const shares = allocateDiscount(
        order.items.map((item) => ({ amountMinor: item.revenueMinor })),
        order.discountMinor,
      );
      order.items.forEach((item, index) => {
        sold.push({
          productId: item.productId,
          sku: item.sku,
          name: item.name,
          quantity: item.quantity,
          revenueMinor: item.revenueMinor - (shares[index] ?? 0n),
        });
      });
    }
    return { capturedMinor, refundedMinor, discountMinor, ordersPaid: paidOrders.length, money, sold, perCustomer };
  }

  /**
   * Advanced analytics (P2, FR-10): the sales report's revenue definition, plus what changed
   * against the previous period of equal length, what sells, whether customers come back and what
   * the shelf is worth. Anything the data cannot support comes back as null rather than zero.
   */
  async analytics(repos: Repositories, ctx: TenantContext, from: Date, to: Date): Promise<AnalyticsReport> {
    assertCan(ctx.role, 'reports.financial.read');
    const spanMs = Math.max(1, to.getTime() - from.getTime());
    const previousFrom = new Date(from.getTime() - spanMs);
    const previousTo = new Date(from.getTime());

    const [current, previous, stock] = await Promise.all([
      this.period(repos, ctx.tenantId, from, to),
      this.period(repos, ctx.tenantId, previousFrom, previousTo),
      repos.reporting.inventoryValue(ctx.tenantId),
    ]);

    const net = current.capturedMinor - current.refundedMinor;
    const previousNet = previous.capturedMinor - previous.refundedMinor;

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      currency: ctx.tenantCurrency,
      revenue: {
        capturedMinor: current.capturedMinor.toString(),
        refundedMinor: current.refundedMinor.toString(),
        discountMinor: current.discountMinor.toString(),
        netMinor: net.toString(),
        ordersPaid: current.ordersPaid,
        averageOrderMinor: averageOrderMinor(current.capturedMinor, current.ordersPaid)?.toString() ?? null,
        refundRatePct: refundRate(current.capturedMinor, current.refundedMinor),
        netChangePct: percentChange(net, previousNet),
      },
      daily: dailySeries(current.money, from, to),
      topProducts: topProducts(current.sold, 5),
      customers: repeatCustomers(current.perCustomer),
      stock: { units: stock.units, valueMinor: stock.valueMinor.toString(), lowStockCount: stock.lowStockCount },
    };
  }

  async dashboard(repos: Repositories, ctx: TenantContext) {
    assertCan(ctx.role, 'dashboard.read');
    const orders = await repos.orders.list(ctx.tenantId, { limit: 100 });
    const byState: Record<string, number> = {};
    for (const order of orders.items) byState[order.state] = (byState[order.state] ?? 0) + 1;
    const inventory = await repos.inventory.list(ctx.tenantId, { lowStock: true, limit: 10 });
    const lowStock = inventory.items.map((row) => ({
      productId: row.productId,
      warehouseId: row.warehouseId,
      available: row.onHand - row.reserved,
    }));
    const financial = canSeeFinancialFields(ctx.role);
    return {
      orders: { total: orders.items.length, byState, nextCursor: orders.nextCursor },
      lowStock,
      revenueVisible: financial,
    };
  }

  async stock(repos: Repositories, ctx: TenantContext, limit: number) {
    const inventory = await repos.inventory.list(ctx.tenantId, { limit });
    const rows = [];
    for (const row of inventory.items) {
      const product = await repos.products.findById(ctx.tenantId, row.productId);
      rows.push({
        productId: row.productId,
        sku: product?.sku ?? null,
        name: product?.name ?? null,
        warehouseId: row.warehouseId,
        onHand: row.onHand,
        reserved: row.reserved,
        available: row.onHand - row.reserved,
      });
    }
    return { items: rows, nextCursor: inventory.nextCursor };
  }

  auditLogs(
    repos: Repositories,
    ctx: TenantContext,
    filter: { action?: string; entityType?: string; limit: number; cursor?: string },
  ): Promise<Page<ReturnType<typeof serializeAudit>>> {
    assertCan(ctx.role, 'audit.read');
    return repos.audit.list(ctx.tenantId, filter).then((page) => ({
      items: page.items.map(serializeAudit),
      nextCursor: page.nextCursor,
    }));
  }
}
