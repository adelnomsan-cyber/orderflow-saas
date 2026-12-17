/**
 * Analytics arithmetic, kept pure so it can be tested without a database or a request.
 *
 * Every function here answers a question a shop owner actually asks - how much came in, is it
 * better than last month, what sells, do people come back, how much money is sitting on the
 * shelf - and every one of them handles the empty case without dividing by zero or inventing a
 * number. A figure the data cannot support is reported as null rather than as 0, because 0% is a
 * claim and "no comparison" is the truth.
 */

export interface MoneyLine {
  readonly date: string;
  readonly amountMinor: bigint;
}

export interface SoldLine {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly quantity: number;
  readonly revenueMinor: bigint;
}

export interface TopProduct {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly unitsSold: number;
  readonly revenueMinor: string;
}

/**
 * Percentage change from one period to the next, or null when there is nothing to compare to.
 * A previous period at or below zero has no meaningful percentage: "+100%" of nothing, or of a
 * period that ended in the red after refunds, would read as a recovery it does not describe.
 */
export function percentChange(current: bigint, previous: bigint): number | null {
  if (previous <= 0n) return null;
  const delta = Number(((current - previous) * 10_000n) / previous) / 100;
  return Math.round(delta * 10) / 10;
}

/** Refunded as a percentage of captured, rounded to one decimal. Null when nothing was captured. */
export function refundRate(capturedMinor: bigint, refundedMinor: bigint): number | null {
  if (capturedMinor === 0n) return null;
  return Math.round(Number((refundedMinor * 1_000n) / capturedMinor)) / 10;
}

/** Average order value in minor units, rounded down. Null when no order was paid. */
export function averageOrderMinor(capturedMinor: bigint, ordersPaid: number): bigint | null {
  if (ordersPaid === 0) return null;
  return capturedMinor / BigInt(ordersPaid);
}

/**
 * A dense daily series: every day in the range appears, with a zero for days that had no money.
 * A sparse series draws a misleading chart, because the gaps look like drops.
 */
export function dailySeries(entries: readonly MoneyLine[], from: Date, to: Date): { date: string; amountMinor: string }[] {
  const byDay = new Map<string, bigint>();
  for (const entry of entries) {
    const day = entry.date.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0n) + entry.amountMinor);
  }
  const series: { date: string; amountMinor: string }[] = [];
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const end = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  while (cursor.getTime() <= end) {
    const key = cursor.toISOString().slice(0, 10);
    series.push({ date: key, amountMinor: (byDay.get(key) ?? 0n).toString() });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return series;
}

/** The products that brought in the most money, with units sold. Ties break on units, then sku. */
export function topProducts(lines: readonly SoldLine[], limit = 5): TopProduct[] {
  const byProduct = new Map<string, { sku: string; name: string; units: number; revenue: bigint }>();
  for (const line of lines) {
    const current = byProduct.get(line.productId) ?? { sku: line.sku, name: line.name, units: 0, revenue: 0n };
    byProduct.set(line.productId, {
      sku: line.sku,
      name: line.name,
      units: current.units + line.quantity,
      revenue: current.revenue + line.revenueMinor,
    });
  }
  return [...byProduct.entries()]
    .map(([productId, value]) => ({
      productId,
      sku: value.sku,
      name: value.name,
      unitsSold: value.units,
      revenueMinor: value.revenue.toString(),
    }))
    .sort((a, b) => {
      if (a.revenueMinor !== b.revenueMinor) return BigInt(b.revenueMinor) > BigInt(a.revenueMinor) ? 1 : -1;
      if (a.unitsSold !== b.unitsSold) return b.unitsSold - a.unitsSold;
      return a.sku.localeCompare(b.sku);
    })
    .slice(0, limit);
}

/** How many customers ordered more than once, out of those who ordered at all. */
export function repeatCustomers(ordersPerCustomer: ReadonlyMap<string, number>): {
  customers: number;
  repeat: number;
  ratePct: number | null;
} {
  let repeat = 0;
  for (const count of ordersPerCustomer.values()) if (count > 1) repeat += 1;
  const customers = ordersPerCustomer.size;
  return {
    customers,
    repeat,
    ratePct: customers === 0 ? null : Math.round((repeat / customers) * 1000) / 10,
  };
}

/** What the stock on hand is worth at the current selling price, and how many units that is. */
export function inventoryValue(rows: readonly { onHand: number; priceMinor: bigint }[]): {
  units: number;
  valueMinor: string;
} {
  let units = 0;
  let value = 0n;
  for (const row of rows) {
    units += row.onHand;
    value += row.priceMinor * BigInt(row.onHand);
  }
  return { units, valueMinor: value.toString() };
}
