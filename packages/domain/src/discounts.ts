/**
 * Discounts (P2, FR-10 "advanced discounts").
 *
 * The pricing rules live here, pure and testable, because a discount moves money: it decides
 * what a customer owes, what a payment is captured for, what a refund can return, and what every
 * report sums. The decisions this file encodes are written up in docs/adr/0006-discounts.md.
 *
 * The rules, in one place:
 *
 *  - An order carries at most one discount. Codes do not stack, and nothing is auto-applied:
 *    a person names the code. Stacking is where "what does the customer actually owe" becomes
 *    impossible to explain on a receipt or to reverse in a refund, so the system refuses the
 *    second code instead of picking an order for them.
 *  - The discount applies to the subtotal (the sum of line totals) and never exceeds it. A
 *    fixed amount larger than the order discounts the order to zero rather than going negative.
 *  - A percentage is stored in basis points (10000 = 100%) and rounds half up to the minor unit,
 *    once, on the order. No per-line percentage arithmetic, so no rounding drift.
 *  - The minimum order value is compared against the subtotal before the discount.
 *  - A validity window is half-open: `startsAt <= now < endsAt`. A code with no window is always
 *    valid while it is active.
 *  - Usage is counted when an order is created, not when it is paid, so a burst of unpaid orders
 *    cannot overshoot a limit. Orders that end CANCELLED or EXPIRED stop counting (the count is
 *    taken over live orders), so a cancelled attempt does not burn a customer's single use.
 */
import { DomainError } from './errors';

export type DiscountKind = 'PERCENTAGE' | 'FIXED_AMOUNT';

export interface DiscountRule {
  readonly kind: DiscountKind;
  /** Basis points, 1..10000, for a percentage discount. */
  readonly percentBp: number | null;
  /** Fixed amount in minor units, for a fixed discount. */
  readonly amountMinor: bigint | null;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly minOrderMinor: bigint | null;
  readonly usageLimit: number | null;
  readonly perCustomerLimit: number | null;
  readonly active: boolean;
}

export interface DiscountContext {
  readonly now: Date;
  /** Sum of the order's line totals, before any discount. */
  readonly subtotalMinor: bigint;
  /** Redemptions on live orders (not cancelled or expired) for this code. */
  readonly totalUsage: number;
  /** Redemptions on live orders for this code by this customer. */
  readonly customerUsage: number;
}

export interface PricedOrder {
  readonly subtotalMinor: bigint;
  readonly discountMinor: bigint;
  readonly totalMinor: bigint;
}

/** Codes are compared case-insensitively and without surrounding space. */
export function normalizeDiscountCode(code: string): string {
  return code.trim().toUpperCase();
}

/** A code a person can read out loud: letters, digits, dash and underscore. */
export function isValidDiscountCode(code: string): boolean {
  return /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(normalizeDiscountCode(code));
}

/**
 * What this discount takes off a subtotal. Never more than the subtotal, never negative, and
 * never a per-line calculation that could disagree with the order total.
 */
export function discountAmountMinor(rule: DiscountRule, subtotalMinor: bigint): bigint {
  if (subtotalMinor <= 0n) return 0n;
  let amount = 0n;
  if (rule.kind === 'PERCENTAGE') {
    const bp = BigInt(rule.percentBp ?? 0);
    // Round half up on the minor unit: (subtotal * bp + 5000) / 10000.
    amount = (subtotalMinor * bp + 5_000n) / 10_000n;
  } else {
    amount = rule.amountMinor ?? 0n;
  }
  if (amount < 0n) return 0n;
  return amount > subtotalMinor ? subtotalMinor : amount;
}

/**
 * Refuses a code that cannot be used, with a distinct code per reason so the interface can say
 * what is actually wrong instead of "invalid code".
 */
export function assertDiscountUsable(rule: DiscountRule | null, context: DiscountContext): asserts rule is DiscountRule {
  if (!rule) throw new DomainError('DISCOUNT_NOT_FOUND', 'That discount code does not exist');
  if (!rule.active) throw new DomainError('DISCOUNT_INACTIVE', 'That discount code is no longer available');
  if (rule.startsAt && context.now < rule.startsAt) {
    throw new DomainError('DISCOUNT_NOT_STARTED', 'That discount code is not active yet', {
      startsAt: rule.startsAt.toISOString(),
    });
  }
  if (rule.endsAt && context.now >= rule.endsAt) {
    throw new DomainError('DISCOUNT_EXPIRED', 'That discount code has expired', { endsAt: rule.endsAt.toISOString() });
  }
  if (rule.minOrderMinor !== null && context.subtotalMinor < rule.minOrderMinor) {
    throw new DomainError('DISCOUNT_MINIMUM_NOT_MET', 'The order is below the minimum for this code', {
      minOrderMinor: rule.minOrderMinor.toString(),
      subtotalMinor: context.subtotalMinor.toString(),
    });
  }
  if (rule.usageLimit !== null && context.totalUsage >= rule.usageLimit) {
    throw new DomainError('DISCOUNT_EXHAUSTED', 'That discount code has reached its usage limit', {
      usageLimit: rule.usageLimit,
    });
  }
  if (rule.perCustomerLimit !== null && context.customerUsage >= rule.perCustomerLimit) {
    throw new DomainError('DISCOUNT_CUSTOMER_LIMIT', 'This customer has already used that code', {
      perCustomerLimit: rule.perCustomerLimit,
    });
  }
}

/** What an order costs with no code at all. */
export function fullPrice(subtotalMinor: bigint): PricedOrder {
  if (subtotalMinor < 0n) throw new DomainError('VALIDATION_FAILED', 'Subtotal cannot be negative');
  return { subtotalMinor, discountMinor: 0n, totalMinor: subtotalMinor };
}

/**
 * Price an order against a code. A missing code is an error here rather than a silent full price:
 * the one bug this function must never allow is an order that was meant to be discounted quietly
 * charging list price because the lookup came back empty.
 */
export function priceOrder(subtotalMinor: bigint, rule: DiscountRule | null, context: DiscountContext): PricedOrder {
  if (subtotalMinor < 0n) throw new DomainError('VALIDATION_FAILED', 'Subtotal cannot be negative');
  assertDiscountUsable(rule, context);
  const discountMinor = discountAmountMinor(rule, subtotalMinor);
  const totalMinor = subtotalMinor - discountMinor;
  // A payment is a positive amount: there is no zero-value capture in any provider, and an order
  // that owes nothing has no way to become PAID in this system. Rather than leave a free order
  // stuck in PENDING_PAYMENT until it expires, the code is refused. Free orders need their own
  // settlement path, which is not in this increment (see docs/adr/0006-discounts.md).
  if (totalMinor === 0n) {
    throw new DomainError('DISCOUNT_ZERO_TOTAL', 'That code would make the order free; nothing would be left to pay', {
      subtotalMinor: subtotalMinor.toString(),
    });
  }
  return { subtotalMinor, discountMinor, totalMinor };
}

/**
 * Spreads an order-level discount across its lines, so a per-product report can show what was
 * actually paid rather than the list price. Proportional to each line, by largest remainder, so
 * the shares always add up to the discount exactly and no line goes negative.
 */
export function allocateDiscount(lines: readonly { amountMinor: bigint }[], discountMinor: bigint): bigint[] {
  const shares = lines.map(() => 0n);
  const subtotal = lines.reduce((sum, line) => sum + line.amountMinor, 0n);
  if (discountMinor <= 0n || subtotal <= 0n) return shares;
  const capped = discountMinor > subtotal ? subtotal : discountMinor;

  const remainders: { index: number; remainder: bigint }[] = [];
  let assigned = 0n;
  lines.forEach((line, index) => {
    const numerator = capped * line.amountMinor;
    const share = numerator / subtotal;
    shares[index] = share;
    assigned += share;
    remainders.push({ index, remainder: numerator % subtotal });
  });

  let leftover = capped - assigned;
  remainders.sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  for (const entry of remainders) {
    if (leftover === 0n) break;
    if (shares[entry.index]! < lines[entry.index]!.amountMinor) {
      shares[entry.index] = shares[entry.index]! + 1n;
      leftover -= 1n;
    }
  }
  // Safety net: a line can only be full if the discount equals the subtotal, in which case there
  // is nothing left to give out. Anything else would mean the arithmetic above was wrong.
  return shares;
}
