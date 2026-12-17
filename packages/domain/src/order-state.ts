/**
 * Order state machine (spec 06). Transitions are declared in one map with their
 * guards and their inventory effect, so no code path can set an arbitrary status and
 * the stock effect of every edge is visible in one place.
 */
import { DomainError, conflict, validationFailed } from './errors';

export const ORDER_STATES = [
  'PENDING_PAYMENT',
  'PAID',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export const TERMINAL_STATES: readonly OrderState[] = ['DELIVERED', 'CANCELLED', 'EXPIRED'];

/** What a transition does to the stock reservation it holds. */
export type StockEffect = 'NONE' | 'RELEASE_RESERVATION' | 'CONSUME_RESERVATION';

export interface TransitionContext {
  /** A verified provider capture matching the order amount and currency. */
  readonly verifiedCapture?: boolean;
  /** Cancellation is running through the refund workflow rather than a bare status edit. */
  readonly viaRefundWorkflow?: boolean;
}

interface Rule {
  readonly effect: StockEffect;
  readonly guard?: (ctx: TransitionContext) => string | null;
}

const RULES: Record<OrderState, Partial<Record<OrderState, Rule>>> = {
  PENDING_PAYMENT: {
    PAID: {
      effect: 'NONE',
      guard: (ctx) => (ctx.verifiedCapture ? null : 'Payment capture is not verified for this order'),
    },
    CANCELLED: { effect: 'RELEASE_RESERVATION' },
    EXPIRED: { effect: 'RELEASE_RESERVATION' },
  },
  PAID: {
    PROCESSING: { effect: 'NONE' },
    // Paid orders are cancelled through the refund workflow; stock is released only
    // once that cancellation is approved.
    CANCELLED: {
      effect: 'RELEASE_RESERVATION',
      guard: (ctx) => (ctx.viaRefundWorkflow ? null : 'A paid order can only be cancelled through the refund workflow'),
    },
  },
  PROCESSING: {
    SHIPPED: { effect: 'CONSUME_RESERVATION' },
    CANCELLED: {
      effect: 'RELEASE_RESERVATION',
      guard: (ctx) =>
        ctx.viaRefundWorkflow ? null : 'A processing order can only be cancelled through the refund workflow',
    },
  },
  SHIPPED: { DELIVERED: { effect: 'NONE' } },
  DELIVERED: {},
  CANCELLED: {},
  EXPIRED: {},
};

export type TransitionDecision =
  | { readonly ok: true; readonly effect: StockEffect }
  | { readonly ok: false; readonly reason: string };

export function isOrderState(value: string): value is OrderState {
  return (ORDER_STATES as readonly string[]).includes(value);
}

export function canTransition(
  from: OrderState,
  to: OrderState,
  ctx: TransitionContext = {},
): TransitionDecision {
  const rule = RULES[from][to];
  if (!rule) {
    if (from === to) return { ok: false, reason: `Order is already ${from}` };
    return { ok: false, reason: `Transition ${from} -> ${to} is not allowed` };
  }
  const guardFailure = rule.guard ? rule.guard(ctx) : null;
  if (guardFailure) return { ok: false, reason: guardFailure };
  return { ok: true, effect: rule.effect };
}

export function assertTransition(
  from: OrderState,
  to: OrderState,
  ctx: TransitionContext = {},
): StockEffect {
  const decision = canTransition(from, to, ctx);
  if (!decision.ok) {
    throw new DomainError('INVALID_STATE_TRANSITION', decision.reason, { from, to });
  }
  return decision.effect;
}

export function allowedTransitions(from: OrderState, ctx: TransitionContext = {}): OrderState[] {
  return ORDER_STATES.filter((to) => canTransition(from, to, ctx).ok);
}

export function isTerminal(state: OrderState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** Optimistic concurrency: the row's version must match what the caller read. */
export function assertVersion(expected: number | undefined, actual: number): void {
  if (expected === undefined) return;
  if (!Number.isInteger(expected) || expected < 0) {
    throw validationFailed('expectedVersion must be a non-negative integer', { expected });
  }
  if (expected !== actual) {
    throw conflict('The order was modified by another request', { expectedVersion: expected, actualVersion: actual });
  }
}
