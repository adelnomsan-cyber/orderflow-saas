import { describe, expect, it } from 'vitest';
import {
  allocateDiscount,
  discountAmountMinor,
  fullPrice,
  isValidDiscountCode,
  normalizeDiscountCode,
  priceOrder,
  type DiscountRule,
} from '@orderflow/domain';

/**
 * The discount arithmetic and the rules about when a code may be used. Every failure case has its
 * own error code, because "invalid code" tells a shop owner nothing about a code that is simply
 * expired or has run out.
 */

const NOW = new Date('2026-12-17T12:00:00.000Z');

const rule = (overrides: Partial<DiscountRule> = {}): DiscountRule => ({
  kind: 'PERCENTAGE',
  percentBp: 1000,
  amountMinor: null,
  startsAt: null,
  endsAt: null,
  minOrderMinor: null,
  usageLimit: null,
  perCustomerLimit: null,
  active: true,
  ...overrides,
});

const context = (overrides: Partial<{ subtotalMinor: bigint; totalUsage: number; customerUsage: number }> = {}) => ({
  now: NOW,
  subtotalMinor: 10_000n,
  totalUsage: 0,
  customerUsage: 0,
  ...overrides,
});

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

describe('discount arithmetic', () => {
  it('takes a percentage of the subtotal, rounded half up to the minor unit', () => {
    expect(discountAmountMinor(rule({ percentBp: 1000 }), 10_000n)).toBe(1000n);
    expect(discountAmountMinor(rule({ percentBp: 1250 }), 10_000n)).toBe(1250n);
    // 10% of 105 is 10.5 minor units: half up gives 11.
    expect(discountAmountMinor(rule({ percentBp: 1000 }), 105n)).toBe(11n);
    // 10% of 104 is 10.4: stays 10.
    expect(discountAmountMinor(rule({ percentBp: 1000 }), 104n)).toBe(10n);
  });

  it('never takes more than the subtotal', () => {
    expect(discountAmountMinor(rule({ kind: 'FIXED_AMOUNT', percentBp: null, amountMinor: 50_000n }), 10_000n)).toBe(
      10_000n,
    );
    expect(discountAmountMinor(rule({ percentBp: 10_000 }), 7_777n)).toBe(7_777n);
  });

  it('is zero for an empty order rather than negative', () => {
    expect(discountAmountMinor(rule({ percentBp: 5000 }), 0n)).toBe(0n);
  });

  it('prices an order as subtotal, discount and total that add up', () => {
    const priced = priceOrder(25_000n, rule({ percentBp: 2000 }), context({ subtotalMinor: 25_000n }));
    expect(priced).toEqual({ subtotalMinor: 25_000n, discountMinor: 5000n, totalMinor: 20_000n });
  });

  it('refuses a code that would leave nothing to pay', () => {
    // There is no zero-amount capture in any provider, so a free order is refused rather than
    // left stuck in PENDING_PAYMENT until it expires.
    expect(codeOf(() => priceOrder(10_000n, rule({ percentBp: 10_000 }), context()))).toBe('DISCOUNT_ZERO_TOTAL');
    expect(codeOf(() => priceOrder(10_000n, rule({ kind: 'FIXED_AMOUNT', percentBp: null, amountMinor: 10_000n }), context()))).toBe(
      'DISCOUNT_ZERO_TOTAL',
    );
  });

  it('refuses to price against a code that was not found, rather than charging list price', () => {
    // The dangerous default: an order meant to be discounted silently costing full price.
    expect(codeOf(() => priceOrder(25_000n, null, context()))).toBe('DISCOUNT_NOT_FOUND');
    expect(fullPrice(25_000n)).toEqual({ subtotalMinor: 25_000n, discountMinor: 0n, totalMinor: 25_000n });
  });
});

describe('when a code may not be used', () => {
  it('accepts a valid code', () => {
    expect(codeOf(() => priceOrder(10_000n, rule(), context()))).toBe('NO_THROW');
  });

  it('names each reason separately', () => {
    const cases: [string, DiscountRule, ReturnType<typeof context>][] = [
      ['DISCOUNT_INACTIVE', rule({ active: false }), context()],
      ['DISCOUNT_NOT_STARTED', rule({ startsAt: new Date('2026-12-20T00:00:00.000Z') }), context()],
      ['DISCOUNT_EXPIRED', rule({ endsAt: new Date('2026-12-17T12:00:00.000Z') }), context()],
      ['DISCOUNT_MINIMUM_NOT_MET', rule({ minOrderMinor: 20_000n }), context()],
      ['DISCOUNT_EXHAUSTED', rule({ usageLimit: 2 }), context({ totalUsage: 2 })],
      ['DISCOUNT_CUSTOMER_LIMIT', rule({ perCustomerLimit: 1 }), context({ customerUsage: 1 })],
    ];
    for (const [expected, candidate, ctx] of cases) {
      expect(codeOf(() => priceOrder(10_000n, candidate, ctx))).toBe(expected);
    }
  });

  it('treats the validity window as half-open', () => {
    // Starts exactly now: usable. Ends exactly now: gone.
    expect(codeOf(() => priceOrder(10_000n, rule({ startsAt: NOW }), context()))).toBe('NO_THROW');
    expect(codeOf(() => priceOrder(10_000n, rule({ endsAt: NOW }), context()))).toBe('DISCOUNT_EXPIRED');
  });

  it('compares the minimum against the subtotal before the discount', () => {
    // 50% off a 100.00 order clears a 100.00 minimum: the minimum is about the order, not the total.
    expect(codeOf(() => priceOrder(10_000n, rule({ minOrderMinor: 10_000n, percentBp: 5000 }), context()))).toBe(
      'NO_THROW',
    );
    expect(codeOf(() => priceOrder(9_999n, rule({ minOrderMinor: 10_000n }), context({ subtotalMinor: 9_999n })))).toBe(
      'DISCOUNT_MINIMUM_NOT_MET',
    );
  });

  it('allows the last permitted use and refuses the one after it', () => {
    expect(codeOf(() => priceOrder(10_000n, rule({ usageLimit: 3 }), context({ totalUsage: 2 })))).toBe('NO_THROW');
    expect(codeOf(() => priceOrder(10_000n, rule({ usageLimit: 3 }), context({ totalUsage: 3 })))).toBe(
      'DISCOUNT_EXHAUSTED',
    );
  });
});

describe('codes', () => {
  it('normalizes case and surrounding space', () => {
    expect(normalizeDiscountCode('  spring-25 ')).toBe('SPRING-25');
  });

  it('accepts a code a person can read out loud and refuses the rest', () => {
    expect(isValidDiscountCode('SPRING25')).toBe(true);
    expect(isValidDiscountCode('spring_25')).toBe(true);
    expect(isValidDiscountCode('A1')).toBe(true);
    expect(isValidDiscountCode('A')).toBe(false);
    expect(isValidDiscountCode('-ABC')).toBe(false);
    expect(isValidDiscountCode('HAS SPACE')).toBe(false);
    expect(isValidDiscountCode('A'.repeat(33))).toBe(false);
  });
});

describe('spreading an order discount across its lines', () => {
  it('gives each line a share proportional to what it cost', () => {
    const lines = [{ amountMinor: 6000n }, { amountMinor: 3000n }, { amountMinor: 1000n }];
    expect(allocateDiscount(lines, 1000n)).toEqual([600n, 300n, 100n]);
  });

  it('always distributes the whole discount, even when it does not divide evenly', () => {
    const lines = [{ amountMinor: 3333n }, { amountMinor: 3333n }, { amountMinor: 3334n }];
    const shares = allocateDiscount(lines, 1000n);
    expect(shares.reduce((sum, share) => sum + share, 0n)).toBe(1000n);
  });

  it('gives the leftover minor unit to the largest remainder, and breaks ties by order', () => {
    // Equal lines: the first two take the extra unit, deterministically.
    const equal = allocateDiscount([{ amountMinor: 1000n }, { amountMinor: 1000n }, { amountMinor: 1000n }], 1000n);
    expect(equal.reduce((sum, share) => sum + share, 0n)).toBe(1000n);
    expect(equal).toEqual([334n, 333n, 333n]);
  });

  it('never discounts a line below zero', () => {
    const lines = [{ amountMinor: 500n }, { amountMinor: 500n }];
    expect(allocateDiscount(lines, 1000n)).toEqual([500n, 500n]);
    expect(allocateDiscount(lines, 5000n)).toEqual([500n, 500n]);
  });

  it('does nothing when there is no discount or no money', () => {
    expect(allocateDiscount([{ amountMinor: 500n }], 0n)).toEqual([0n]);
    expect(allocateDiscount([], 100n)).toEqual([]);
  });
});
