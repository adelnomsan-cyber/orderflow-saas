import {
  assertAdjustmentAllowed,
  assertCan,
  assertTransferLines,
  notFound,
  movementForAdjustment,
  movementForTransfer,
  type StockMovement,
  type TransferLine,
} from '@orderflow/domain';
import { randomUUID } from 'node:crypto';
import type { InventoryRecord, Page, Repositories, StockMovementRecord } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';
import { DomainError } from '@orderflow/domain';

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

  /**
   * Move stock between warehouses as one atomic operation (P2, FR-10).
   *
   * Every line is checked against the source's available quantity before anything is written, so
   * a shortfall on the last line cannot leave the first lines moved. The caller's transaction is
   * the unit of atomicity: if any write fails, neither warehouse changes and no ledger row
   * survives. Each half of the move appends its own movement carrying the same transfer id, so
   * the ledger shows where stock went and where it came from.
   */
  async transfer(
    repos: Repositories,
    ctx: TenantContext,
    input: { fromWarehouseId: string; toWarehouseId: string; items: readonly TransferLine[]; reason?: string },
  ): Promise<{ transferId: string; moved: readonly TransferLine[] }> {
    assertCan(ctx.role, 'inventory.write');
    assertTransferLines(input.fromWarehouseId, input.toWarehouseId, input.items);

    const from = await repos.warehouses.findById(ctx.tenantId, input.fromWarehouseId);
    if (!from) throw notFound('Source warehouse not found');
    const to = await repos.warehouses.findById(ctx.tenantId, input.toWarehouseId);
    if (!to) throw notFound('Destination warehouse not found');

    for (const line of input.items) {
      const product = await repos.products.findById(ctx.tenantId, line.productId);
      if (!product) throw notFound('Product not found');
    }

    // Read both sides first: findRows locks in a deterministic order, which keeps two
    // transfers in opposite directions from deadlocking on each other.
    const sourceKeys = input.items.map((line) => ({ warehouseId: input.fromWarehouseId, productId: line.productId }));
    const targetKeys = input.items.map((line) => ({ warehouseId: input.toWarehouseId, productId: line.productId }));
    const sourceRows = await repos.inventory.findRows(ctx.tenantId, [...sourceKeys, ...targetKeys]);
    const rowFor = (warehouseId: string, productId: string) =>
      sourceRows.find((row) => row.warehouseId === warehouseId && row.productId === productId);

    const shortages: { productId: string; requested: number; available: number }[] = [];
    for (const line of input.items) {
      const available = rowFor(input.fromWarehouseId, line.productId);
      const free = available ? available.onHand - available.reserved : 0;
      if (free < line.quantity) {
        shortages.push({ productId: line.productId, requested: line.quantity, available: Math.max(0, free) });
      }
    }
    if (shortages.length > 0) {
      throw new DomainError('INSUFFICIENT_STOCK', 'Not enough available stock to transfer', {
        warehouseId: input.fromWarehouseId,
        shortages,
      });
    }

    const transferId = randomUUID();
    const reason = input.reason?.trim() || `Transfer ${from.code} to ${to.code}`;

    for (const line of input.items) {
      const source = rowFor(input.fromWarehouseId, line.productId)!;
      await repos.inventory.save({ ...source, onHand: source.onHand - line.quantity });

      const target = rowFor(input.toWarehouseId, line.productId) ?? {
        tenantId: ctx.tenantId,
        warehouseId: input.toWarehouseId,
        productId: line.productId,
        onHand: 0,
        reserved: 0,
        updatedAt: new Date(),
      };
      await repos.inventory.save({ ...target, onHand: target.onHand + line.quantity });

      const out = movementForTransfer('out', line.quantity, reason);
      await repos.movements.append({
        tenantId: ctx.tenantId,
        productId: line.productId,
        warehouseId: input.fromWarehouseId,
        type: out.type,
        onHandDelta: out.onHandDelta,
        reservedDelta: out.reservedDelta,
        reason: out.reason,
        actorId: ctx.actorId,
        orderId: null,
        transferId,
        requestId: ctx.requestId,
      });
      const into = movementForTransfer('in', line.quantity, reason);
      await repos.movements.append({
        tenantId: ctx.tenantId,
        productId: line.productId,
        warehouseId: input.toWarehouseId,
        type: into.type,
        onHandDelta: into.onHandDelta,
        reservedDelta: into.reservedDelta,
        reason: into.reason,
        actorId: ctx.actorId,
        orderId: null,
        transferId,
        requestId: ctx.requestId,
      });
    }

    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'inventory.transfer',
      entityType: 'transfer',
      entityId: transferId,
      requestId: ctx.requestId,
      metadata: {
        fromWarehouseId: input.fromWarehouseId,
        toWarehouseId: input.toWarehouseId,
        lines: input.items.length,
        reason,
      },
    });

    return { transferId, moved: input.items };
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
