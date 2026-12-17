import {
  assertAdjustmentAllowed,
  assertCan,
  notFound,
  movementForAdjustment,
  type StockMovement,
} from '@orderflow/domain';
import type { InventoryRecord, Page, Repositories, StockMovementRecord } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';

export interface InventoryView extends InventoryRecord {
  readonly available: number;
}

/** Stock levels, the movement ledger and manual adjustments (FR-04). */
export class InventoryService {
  async list(
    repos: Repositories,
    ctx: TenantContext,
    filter: { productId?: string; lowStock?: boolean; limit: number; cursor?: string },
  ): Promise<Page<InventoryView>> {
    const page = await repos.inventory.list(ctx.tenantId, filter);
    return {
      items: page.items.map((row) => ({ ...row, available: row.onHand - row.reserved })),
      nextCursor: page.nextCursor,
    };
  }

  listMovements(
    repos: Repositories,
    ctx: TenantContext,
    productId: string,
    limit: number,
  ): Promise<StockMovementRecord[]> {
    return repos.movements.listByProduct(ctx.tenantId, productId, limit);
  }

  /**
   * Atomic adjustment: the row is read and written inside the caller's transaction, the
   * reduction-below-reserved rule is checked in the domain, and every change appends a
   * ledger row with the mandatory reason.
   */
  async adjust(
    repos: Repositories,
    ctx: TenantContext,
    input: { productId: string; warehouseId: string; onHandDelta: number; reason: string },
  ): Promise<InventoryRecord> {
    assertCan(ctx.role, 'inventory.write');
    const product = await repos.products.findById(ctx.tenantId, input.productId);
    if (!product) throw notFound('Product not found');
    const warehouse = await repos.warehouses.findById(ctx.tenantId, input.warehouseId);
    if (!warehouse) throw notFound('Warehouse not found');

    const [existing] = await repos.inventory.findRows(ctx.tenantId, [
      { warehouseId: input.warehouseId, productId: input.productId },
    ]);
    const current: InventoryRecord = existing ?? {
      tenantId: ctx.tenantId,
      warehouseId: input.warehouseId,
      productId: input.productId,
      onHand: 0,
      reserved: 0,
      updatedAt: new Date(),
    };
    const nextOnHand = current.onHand + input.onHandDelta;
    assertAdjustmentAllowed(current, nextOnHand);
    const movement: StockMovement = movementForAdjustment(input.onHandDelta, input.reason);
    const saved = await repos.inventory.save({ ...current, onHand: nextOnHand });
    await repos.movements.append({
      tenantId: ctx.tenantId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      type: movement.type,
      onHandDelta: movement.onHandDelta,
      reservedDelta: movement.reservedDelta,
      reason: movement.reason,
      actorId: ctx.actorId,
      orderId: null,
      requestId: ctx.requestId,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'inventory.adjust',
      entityType: 'inventory',
      entityId: input.productId,
      requestId: ctx.requestId,
      metadata: { warehouseId: input.warehouseId, delta: input.onHandDelta, reason: input.reason },
    });
    return saved;
  }

  async createWarehouse(
    repos: Repositories,
    ctx: TenantContext,
    input: { code: string; name: string; isDefault?: boolean },
  ) {
    assertCan(ctx.role, 'settings.write');
    return repos.warehouses.create({
      tenantId: ctx.tenantId,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      isDefault: input.isDefault ?? false,
    });
  }

  listWarehouses(repos: Repositories, ctx: TenantContext) {
    return repos.warehouses.list(ctx.tenantId);
  }
}
