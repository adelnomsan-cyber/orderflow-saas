import { describe, expect, it } from 'vitest';
import { DomainError } from './errors';
import {
  aggregateLines,
  assertAdjustmentAllowed,
  assertReservationPlan,
  assertStockInvariant,
  availableQuantity,
  consumeStock,
  lockOrderKey,
  movementForAdjustment,
  movementForShipment,
  planReservation,
  releaseStock,
  reserveStock,
  sortForLocking,
  type StockRow,
} from './inventory';

const tenantId = 't1';
const warehouseId = 'w1';
const row = (productId: string, onHand: number, reserved = 0): StockRow => ({
  tenantId,
  warehouseId,
  productId,
  onHand,
  reserved,
});

describe('inventory', () => {
  it('aggregates duplicate product lines instead of double reserving (AC-06)', () => {
    const lines = aggregateLines([
      { tenantId, warehouseId, productId: 'p1', quantity: 2 },
      { tenantId, warehouseId, productId: 'p1', quantity: 3 },
      { tenantId, warehouseId, productId: 'p2', quantity: 1 },
    ]);
    expect(lines).toEqual([
      { tenantId, warehouseId, productId: 'p1', quantity: 5 },
      { tenantId, warehouseId, productId: 'p2', quantity: 1 },
    ]);
  });

  it('rejects a non-positive quantity and an empty order', () => {
    expect(() => aggregateLines([])).toThrowError(/at least one item/);
    expect(() => aggregateLines([{ tenantId, warehouseId, productId: 'p1', quantity: 0 }])).toThrowError(DomainError);
    expect(() => aggregateLines([{ tenantId, warehouseId, productId: 'p1', quantity: 1.5 }])).toThrowError(DomainError);
  });

  it('sorts rows into a deterministic lock order', () => {
    const sorted = sortForLocking([row('p9', 1), row('p1', 1), row('p5', 1)]);
    expect(sorted.map((item) => item.productId)).toEqual(['p1', 'p5', 'p9']);
    expect(lockOrderKey({ warehouseId: 'w1', productId: 'p1' })).toBe('w1:p1');
  });

  it('reports availability as on_hand - reserved', () => {
    expect(availableQuantity(row('p1', 10, 4))).toBe(6);
  });

  it('rejects a row where reserved exceeds on_hand', () => {
    expect(() => assertStockInvariant({ onHand: 2, reserved: 3 })).toThrowError(/0 <= reserved <= on_hand/);
  });

  it('plans an all-or-nothing reservation (AC-06: one missing line reserves nothing)', () => {
    const plan = planReservation(
      [
        { tenantId, warehouseId, productId: 'p1', quantity: 2 },
        { tenantId, warehouseId, productId: 'p2', quantity: 5 },
      ],
      [row('p1', 10, 0), row('p2', 3, 1)],
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.shortages).toEqual([
        { key: { tenantId, warehouseId, productId: 'p2' }, requested: 5, available: 2 },
      ]);
    }
    expect(() => assertReservationPlan(plan)).toThrowError(/Not enough available stock/);
  });

  it('plans a successful reservation and reports the full allocation', () => {
    const plan = planReservation(
      [{ tenantId, warehouseId, productId: 'p1', quantity: 4 }],
      [row('p1', 10, 3)],
    );
    const allocations = assertReservationPlan(plan);
    expect(allocations).toHaveLength(1);
    expect(allocations[0]?.quantity).toBe(4);
  });

  it('treats an unknown product row as zero available stock', () => {
    const plan = planReservation([{ tenantId, warehouseId, productId: 'ghost', quantity: 1 }], [row('p1', 10)]);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.shortages[0]?.available).toBe(0);
  });

  it('models the last-unit race: the second reservation fails (AC-05)', () => {
    const stock = row('p1', 1, 0);
    const first = planReservation([{ tenantId, warehouseId, productId: 'p1', quantity: 1 }], [stock]);
    const afterFirst = reserveStock(stock, 1);
    const second = planReservation([{ tenantId, warehouseId, productId: 'p1', quantity: 1 }], [afterFirst]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(availableQuantity(afterFirst)).toBe(0);
  });

  it('releases exactly once and refuses to over-release', () => {
    const reserved = reserveStock(row('p1', 5), 3);
    const released = releaseStock(reserved, 3);
    expect(released.reserved).toBe(0);
    expect(() => releaseStock(released, 1)).toThrowError(/exceeds the reserved quantity/);
  });

  it('consumes reserved and on-hand together on shipment', () => {
    const shipped = consumeStock(row('p1', 10, 4), 4);
    expect(shipped).toEqual({ tenantId, warehouseId, productId: 'p1', onHand: 6, reserved: 0 });
    expect(() => consumeStock(row('p1', 10, 1), 2)).toThrowError(/exceeds the reserved quantity/);
  });

  it('refuses an adjustment that would drop stock below the reserved quantity', () => {
    expect(() => assertAdjustmentAllowed({ onHand: 10, reserved: 4 }, 4)).not.toThrow();
    expect(() => assertAdjustmentAllowed({ onHand: 10, reserved: 4 }, 3)).toThrowError(/below the reserved quantity/);
    expect(() => assertAdjustmentAllowed({ onHand: 10, reserved: 0 }, -1)).toThrowError(DomainError);
  });

  it('builds ledger movements with a mandatory reason', () => {
    expect(movementForAdjustment(5, 'delivery from supplier')).toMatchObject({ type: 'RECEIPT', onHandDelta: 5 });
    expect(movementForAdjustment(-2, 'damaged')).toMatchObject({ type: 'ADJUSTMENT', onHandDelta: -2 });
    expect(() => movementForAdjustment(-2, '  ')).toThrowError(/requires a reason/);
    expect(() => movementForAdjustment(0, 'noop')).toThrowError(DomainError);
    expect(movementForShipment(2)).toEqual({
      type: 'SHIPMENT',
      onHandDelta: -2,
      reservedDelta: -2,
      reason: 'order shipped',
    });
  });
});
