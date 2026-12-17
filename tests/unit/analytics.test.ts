import { describe, expect, it } from 'vitest';
import {
  averageOrderMinor,
  dailySeries,
  inventoryValue,
  percentChange,
  refundRate,
  repeatCustomers,
  topProducts,
  type MoneyLine,
  type SoldLine,
} from '@orderflow/domain';

/**
 * The analytics arithmetic, tested without a database. The empty cases matter as much as the
 * populated ones: a report that prints 0% growth when there is no previous period is lying, so
 * these functions return null and the interface has to say "no comparison" instead.
 */
describe('percent change', () => {
  it('reports growth and decline to one decimal', () => {
    expect(percentChange(15000n, 10000n)).toBe(50);
    expect(percentChange(10000n, 15000n)).toBe(-33.3);
    expect(percentChange(20000n, 20000n)).toBe(0);
    expect(percentChange(12345n, 10000n)).toBe(23.5);
  });

  it('has nothing to compare against when the previous period made nothing', () => {
    expect(percentChange(5000n, 0n)).toBeNull();
  });

  it('refuses a percentage against a negative previous period', () => {
    // Refunds can leave a period below zero. "Up 300%" from -5.00 is not a number a shop owner
    // can act on, so the report says there is no comparison instead.
    expect(percentChange(1000n, -500n)).toBeNull();
    expect(percentChange(-1000n, 1000n)).toBe(-200);
  });

  it('stays exact on amounts far above what a float can hold cleanly', () => {
    expect(percentChange(1_000_000_000_001n, 1_000_000_000_000n)).toBe(0);
    expect(percentChange(2_000_000_000_000n, 1_000_000_000_000n)).toBe(100);
  });
});

describe('refund rate', () => {
  it('is refunded over captured, to one decimal', () => {
    expect(refundRate(20000n, 5000n)).toBe(25);
    expect(refundRate(30000n, 10000n)).toBe(33.3);
    expect(refundRate(10000n, 0n)).toBe(0);
    expect(refundRate(3n, 1n)).toBe(33.3);
  });

  it('is null when nothing was captured, rather than 0%', () => {
    expect(refundRate(0n, 0n)).toBeNull();
  });
});

describe('average order value', () => {
  it('divides captured money by paid orders, rounding down', () => {
    expect(averageOrderMinor(30000n, 3)).toBe(10000n);
    expect(averageOrderMinor(10000n, 3)).toBe(3333n);
  });

  it('is null when no order was paid', () => {
    expect(averageOrderMinor(0n, 0)).toBeNull();
  });
});

describe('daily series', () => {
  const day = (date: string, amountMinor: bigint): MoneyLine => ({ date: `${date}T10:00:00.000Z`, amountMinor });

  it('fills every day in the range, including the empty ones', () => {
    const series = dailySeries(
      [day('2026-03-01', 1000n), day('2026-03-03', 2500n)],
      new Date('2026-03-01T00:00:00.000Z'),
      new Date('2026-03-03T23:59:59.000Z'),
    );
    expect(series).toEqual([
      { date: '2026-03-01', amountMinor: '1000' },
      { date: '2026-03-02', amountMinor: '0' },
      { date: '2026-03-03', amountMinor: '2500' },
    ]);
  });

  it('sums several money lines on the same day, refunds included as negatives', () => {
    const series = dailySeries(
      [day('2026-03-02', 5000n), day('2026-03-02', 2000n), day('2026-03-02', -1500n)],
      new Date('2026-03-02T00:00:00.000Z'),
      new Date('2026-03-02T12:00:00.000Z'),
    );
    expect(series).toEqual([{ date: '2026-03-02', amountMinor: '5500' }]);
  });

  it('returns one zero day for a single-day range with no money', () => {
    const series = dailySeries([], new Date('2026-03-05T08:00:00.000Z'), new Date('2026-03-05T20:00:00.000Z'));
    expect(series).toEqual([{ date: '2026-03-05', amountMinor: '0' }]);
  });

  it('returns an empty series when the range is empty rather than inventing a day', () => {
    const series = dailySeries([], new Date('2026-03-05T00:00:00.000Z'), new Date('2026-03-04T00:00:00.000Z'));
    expect(series).toEqual([]);
  });
});

describe('top products', () => {
  const line = (productId: string, sku: string, quantity: number, revenueMinor: bigint): SoldLine => ({
    productId,
    sku,
    name: `Product ${sku}`,
    quantity,
    revenueMinor,
  });

  it('ranks by revenue and adds up repeated lines', () => {
    const ranked = topProducts([
      line('p1', 'AAA', 1, 5000n),
      line('p2', 'BBB', 2, 9000n),
      line('p1', 'AAA', 3, 4000n),
    ]);
    expect(ranked.map((product) => [product.sku, product.unitsSold, product.revenueMinor])).toEqual([
      ['AAA', 4, '9000'],
      ['BBB', 2, '9000'],
    ]);
  });

  it('breaks a revenue tie on units, then on sku', () => {
    const ranked = topProducts([line('p1', 'ZZZ', 1, 5000n), line('p2', 'AAA', 5, 5000n)]);
    expect(ranked.map((product) => product.sku)).toEqual(['AAA', 'ZZZ']);
    const sameUnits = topProducts([line('p1', 'ZZZ', 2, 5000n), line('p2', 'AAA', 2, 5000n)]);
    expect(sameUnits.map((product) => product.sku)).toEqual(['AAA', 'ZZZ']);
  });

  it('honours the limit and returns nothing for no sales', () => {
    const many = Array.from({ length: 8 }, (_, index) => line(`p${index}`, `S${index}`, 1, BigInt(1000 - index)));
    expect(topProducts(many, 3)).toHaveLength(3);
    expect(topProducts([], 5)).toEqual([]);
  });
});

describe('repeat customers', () => {
  it('counts the customers who ordered more than once', () => {
    const result = repeatCustomers(
      new Map([
        ['c1', 3],
        ['c2', 1],
        ['c3', 2],
        ['c4', 1],
      ]),
    );
    expect(result).toEqual({ customers: 4, repeat: 2, ratePct: 50 });
  });

  it('has no rate when nobody ordered', () => {
    expect(repeatCustomers(new Map())).toEqual({ customers: 0, repeat: 0, ratePct: null });
  });

  it('is 0% when everyone ordered exactly once', () => {
    expect(repeatCustomers(new Map([['c1', 1], ['c2', 1]]))).toEqual({ customers: 2, repeat: 0, ratePct: 0 });
  });
});

describe('inventory value', () => {
  it('values stock at the selling price and counts the units', () => {
    expect(
      inventoryValue([
        { onHand: 3, priceMinor: 1000n },
        { onHand: 2, priceMinor: 250n },
      ]),
    ).toEqual({ units: 5, valueMinor: '3500' });
  });

  it('is zero, not null, for an empty shelf', () => {
    expect(inventoryValue([])).toEqual({ units: 0, valueMinor: '0' });
  });
});
