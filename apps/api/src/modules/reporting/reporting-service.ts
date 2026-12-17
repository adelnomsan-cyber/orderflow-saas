import { assertCan, canSeeFinancialFields } from '@orderflow/domain';
import type { Page, Repositories } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { serializeAudit } from '../../core/serializers';

export interface SalesReport {
  readonly from: string;
  readonly to: string;
  readonly currency: string;
  readonly capturedMinor: string;
  readonly refundedMinor: string;
  readonly netMinor: string;
  readonly ordersPaid: number;
  readonly daily: readonly { date: string; netMinor: string }[];
}

/**
 * Reporting (FR-07, AC-12): revenue is captured payments minus successful refunds for the
 * tenant and date range. Failed or pending payments never count.
 */
export class ReportingService {
  async sales(repos: Repositories, ctx: TenantContext, from: Date, to: Date): Promise<SalesReport> {
    assertCan(ctx.role, 'reports.financial.read');
    const orders = await repos.orders.list(ctx.tenantId, { from, to, limit: 100 });
    const all = [...orders.items];
    let cursor = orders.nextCursor;
    while (cursor) {
      const next = await repos.orders.list(ctx.tenantId, { from, to, limit: 100, cursor });
      all.push(...next.items);
      cursor = next.nextCursor;
    }

    let capturedMinor = 0n;
    let refundedMinor = 0n;
    let ordersPaid = 0;
    const daily = new Map<string, bigint>();
    for (const order of all) {
      const payments = await repos.payments.listByOrder(ctx.tenantId, order.id);
      for (const payment of payments) {
        if (payment.status !== 'CAPTURED') continue;
        capturedMinor += payment.amountMinor;
        ordersPaid += 1;
        const day = payment.createdAt.toISOString().slice(0, 10);
        daily.set(day, (daily.get(day) ?? 0n) + payment.amountMinor);
        for (const refund of await repos.refunds.listByPayment(ctx.tenantId, payment.id)) {
          if (refund.status !== 'SUCCEEDED') continue;
          refundedMinor += refund.amountMinor;
          daily.set(day, (daily.get(day) ?? 0n) - refund.amountMinor);
        }
      }
    }
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      currency: ctx.tenantCurrency,
      capturedMinor: capturedMinor.toString(),
      refundedMinor: refundedMinor.toString(),
      netMinor: (capturedMinor - refundedMinor).toString(),
      ordersPaid,
      daily: [...daily.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, net]) => ({ date, netMinor: net.toString() })),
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
