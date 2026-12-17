/**
 * Inventory invariants (spec 06). All arithmetic is pure and all-or-nothing: an order
 * with one unavailable line reserves nothing (AC-06), availability is always
 * on_hand - reserved, and reserved can never exceed on_hand (CHECK constraint mirrored
 * here so the service fails before the database does).
 */
import { DomainError, conflict, validationFailed } from './errors';

export interface StockKey {
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly productId: string;
}

export interface StockRow extends StockKey {
  readonly onHand: number;
  readonly reserved: number;
}

export interface RequestedLine extends StockKey {
  readonly quantity: number;
}

/** Deterministic lock order: warehouse then product, so two concurrent orders take rows in the same order. */
export function lockOrderKey(key: Pick<StockKey, 'warehouseId' | 'productId'>): string {
  return `${key.warehouseId}:${key.productId}`;
}

export function sortForLocking<T extends Pick<StockKey, 'warehouseId' | 'productId'>>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const left = lockOrderKey(a);
    const right = lockOrderKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** Aggregate duplicate product/warehouse lines instead of double-reserving the same row. */
export function aggregateLines(lines: readonly RequestedLine[]): RequestedLine[] {
  if (lines.length === 0) throw validationFailed('An order needs at least one item');
  const merged = new Map<string, RequestedLine>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw validationFailed('Item quantity must be a positive integer', { productId: line.productId });
    }
    if (!line.tenantId || !line.warehouseId || !line.productId) {
      throw validationFailed('Every item needs a tenant, a warehouse and a product');
    }
    const key = lockOrderKey(line);
    const existing = merged.get(key);
    if (existing) {
      merged.set(key, { ...existing, quantity: existing.quantity + line.quantity });
    } else {
      merged.set(key, { ...line });
    }
  }
  return sortForLocking([...merged.values()]);
}

export function availableQuantity(row: Pick<StockRow, 'onHand' | 'reserved'>): number {
  assertStockInvariant(row);
  return row.onHand - row.reserved;
}

export function assertStockInvariant(row: Pick<StockRow, 'onHand' | 'reserved'>): void {
  if (!Number.isInteger(row.onHand) || !Number.isInteger(row.reserved)) {
    throw validationFailed('Stock quantities must be integers');
  }
  if (row.onHand < 0 || row.reserved < 0 || row.reserved > row.onHand) {
    throw new DomainError('STOCK_BELOW_RESERVED', 'Stock invariant 0 <= reserved <= on_hand is violated', {
      onHand: row.onHand,
      reserved: row.reserved,
    });
  }
}

export interface Allocation<T extends StockRow = StockRow> {
  readonly key: StockKey;
  readonly quantity: number;
  readonly row: T;
}

export type ReservationPlan<T extends StockRow = StockRow> =
  | { readonly ok: true; readonly allocations: readonly Allocation<T>[] }
  | {
      readonly ok: false;
      readonly shortages: readonly { readonly key: StockKey; readonly requested: number; readonly available: number }[];
    };

/** Plan a reservation against the rows read under lock. Never partially reserves. */
export function planReservation<T extends StockRow>(
  lines: readonly RequestedLine[],
  rows: readonly T[],
): ReservationPlan<T> {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    byKey.set(lockOrderKey(row), row);
  }
  const shortages: { key: StockKey; requested: number; available: number }[] = [];
  const allocations: Allocation<T>[] = [];
  for (const line of aggregateLines(lines)) {
    const row = byKey.get(lockOrderKey(line));
    if (!row) {
      shortages.push({ key: keyOf(line), requested: line.quantity, available: 0 });
      continue;
    }
    const available = availableQuantity(row);
    if (available < line.quantity) {
      shortages.push({ key: keyOf(line), requested: line.quantity, available });
      continue;
    }
    allocations.push({ key: keyOf(line), quantity: line.quantity, row });
  }
  if (shortages.length > 0) return { ok: false, shortages };
  return { ok: true, allocations };
}

/** Throws INSUFFICIENT_STOCK (409) with every shortage in the details, for a single response. */
export function assertReservationPlan<T extends StockRow>(plan: ReservationPlan<T>): readonly Allocation<T>[] {
  if (plan.ok) return plan.allocations;
  throw new DomainError('INSUFFICIENT_STOCK', 'Not enough available stock', {
    shortages: plan.shortages.map((shortage) => ({
      productId: shortage.key.productId,
      warehouseId: shortage.key.warehouseId,
      requested: shortage.requested,
      available: shortage.available,
    })),
  });
}

export function reserveStock<T extends StockRow>(row: T, quantity: number): T {
  assertPositiveQuantity(quantity);
  const next = { ...row, reserved: row.reserved + quantity };
  assertStockInvariant(next);
  return next as T;
}

export function releaseStock<T extends StockRow>(row: T, quantity: number): T {
  assertPositiveQuantity(quantity);
  if (row.reserved < quantity) {
    throw conflict('Reservation release exceeds the reserved quantity', {
      reserved: row.reserved,
      requested: quantity,
    });
  }
  const next = { ...row, reserved: row.reserved - quantity };
  assertStockInvariant(next);
  return next as T;
}

/** Shipping consumes the reservation and the on-hand quantity together. */
export function consumeStock<T extends StockRow>(row: T, quantity: number): T {
  assertPositiveQuantity(quantity);
  if (row.reserved < quantity) {
    throw conflict('Shipment exceeds the reserved quantity', { reserved: row.reserved, requested: quantity });
  }
  const next = { ...row, reserved: row.reserved - quantity, onHand: row.onHand - quantity };
  assertStockInvariant(next);
  return next as T;
}

/** A manual adjustment may never push on-hand below what is already reserved. */
export function assertAdjustmentAllowed(row: Pick<StockRow, 'onHand' | 'reserved'>, nextOnHand: number): void {
  if (!Number.isInteger(nextOnHand) || nextOnHand < 0) {
    throw validationFailed('Adjusted on-hand quantity must be a non-negative integer', { nextOnHand });
  }
  if (nextOnHand < row.reserved) {
    throw new DomainError('STOCK_BELOW_RESERVED', 'Adjusted stock would fall below the reserved quantity', {
      nextOnHand,
      reserved: row.reserved,
    });
  }
}

export const STOCK_MOVEMENT_TYPES = [
  'RECEIPT',
  'ADJUSTMENT',
  'RESERVATION',
  'RELEASE',
  'SHIPMENT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export interface StockMovement {
  readonly type: StockMovementType;
  readonly onHandDelta: number;
  readonly reservedDelta: number;
  readonly reason: string;
}

export function movementForReservation(quantity: number, reason = 'order reservation'): StockMovement {
  return { type: 'RESERVATION', onHandDelta: 0, reservedDelta: quantity, reason };
}

export function movementForRelease(quantity: number, reason: string): StockMovement {
  return { type: 'RELEASE', onHandDelta: 0, reservedDelta: -quantity, reason };
}

export function movementForShipment(quantity: number): StockMovement {
  return { type: 'SHIPMENT', onHandDelta: -quantity, reservedDelta: -quantity, reason: 'order shipped' };
}

export interface TransferLine {
  readonly productId: string;
  readonly quantity: number;
}

/** A transfer is between two different warehouses, with each product named once. */
export function assertTransferLines(
  fromWarehouseId: string,
  toWarehouseId: string,
  lines: readonly TransferLine[],
): void {
  if (fromWarehouseId === toWarehouseId) {
    throw validationFailed('A transfer needs two different warehouses');
  }
  if (lines.length === 0) throw validationFailed('A transfer needs at least one line');
  const seen = new Set<string>();
  for (const line of lines) {
    assertPositiveQuantity(line.quantity);
    if (seen.has(line.productId)) {
      throw validationFailed('Each product may appear once per transfer', { productId: line.productId });
    }
    seen.add(line.productId);
  }
}

/** The ledger row for one half of a transfer: out of the source, into the destination. */
export function movementForTransfer(direction: 'out' | 'in', quantity: number, reason: string): StockMovement {
  assertPositiveQuantity(quantity);
  return {
    type: direction === 'out' ? 'TRANSFER_OUT' : 'TRANSFER_IN',
    onHandDelta: direction === 'out' ? -quantity : quantity,
    reservedDelta: 0,
    reason,
  };
}

export function movementForAdjustment(onHandDelta: number, reason: string): StockMovement {
  if (!Number.isInteger(onHandDelta) || onHandDelta === 0) {
    throw validationFailed('An adjustment needs a non-zero integer delta');
  }
  if (!reason.trim()) throw validationFailed('A stock adjustment requires a reason');
  return { type: onHandDelta > 0 ? 'RECEIPT' : 'ADJUSTMENT', onHandDelta, reservedDelta: 0, reason };
}

function keyOf(key: StockKey): StockKey {
  return { tenantId: key.tenantId, warehouseId: key.warehouseId, productId: key.productId };
}

function assertPositiveQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw validationFailed('Quantity must be a positive integer', { quantity });
  }
}
