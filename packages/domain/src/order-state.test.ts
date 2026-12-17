import { describe, expect, it } from 'vitest';
import { DomainError } from './errors';
import {
  ORDER_STATES,
  allowedTransitions,
  assertTransition,
  assertVersion,
  canTransition,
  isTerminal,
  type OrderState,
} from './order-state';

describe('order state machine', () => {
  it('allows the happy path pending -> paid -> processing -> shipped -> delivered', () => {
    expect(assertTransition('PENDING_PAYMENT', 'PAID', { verifiedCapture: true })).toBe('NONE');
    expect(assertTransition('PAID', 'PROCESSING')).toBe('NONE');
    expect(assertTransition('PROCESSING', 'SHIPPED')).toBe('CONSUME_RESERVATION');
    expect(assertTransition('SHIPPED', 'DELIVERED')).toBe('NONE');
  });

  it('releases the reservation on cancel and expiry from PENDING_PAYMENT', () => {
    expect(assertTransition('PENDING_PAYMENT', 'CANCELLED')).toBe('RELEASE_RESERVATION');
    expect(assertTransition('PENDING_PAYMENT', 'EXPIRED')).toBe('RELEASE_RESERVATION');
  });

  it('refuses to mark an order paid without a verified capture (AC-07)', () => {
    const decision = canTransition('PENDING_PAYMENT', 'PAID');
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toMatch(/capture is not verified/);
    expect(() => assertTransition('PENDING_PAYMENT', 'PAID', {})).toThrowError(DomainError);
  });

  it('refuses a paid order cancellation that skips the refund workflow', () => {
    expect(canTransition('PAID', 'CANCELLED').ok).toBe(false);
    expect(assertTransition('PAID', 'CANCELLED', { viaRefundWorkflow: true })).toBe('RELEASE_RESERVATION');
    expect(assertTransition('PROCESSING', 'CANCELLED', { viaRefundWorkflow: true })).toBe('RELEASE_RESERVATION');
  });

  it('rejects arbitrary status edits from terminal states (AC-11)', () => {
    for (const terminal of ['DELIVERED', 'CANCELLED', 'EXPIRED'] as const) {
      expect(allowedTransitions(terminal)).toEqual([]);
      expect(isTerminal(terminal)).toBe(true);
      for (const target of ORDER_STATES) {
        expect(canTransition(terminal, target).ok).toBe(false);
      }
    }
  });

  it('rejects skipping a step, e.g. paid straight to shipped', () => {
    const decision = canTransition('PAID', 'SHIPPED');
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toContain('PAID -> SHIPPED');
  });

  it('reports a no-op transition as already in that state', () => {
    const decision = canTransition('PAID', 'PAID');
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toBe('Order is already PAID');
  });

  it('gives every state a rule entry so no edge is undefined by accident', () => {
    for (const from of ORDER_STATES) {
      expect(() => allowedTransitions(from, { verifiedCapture: true, viaRefundWorkflow: true })).not.toThrow();
    }
  });

  it('enforces the version check for concurrent writes', () => {
    expect(() => assertVersion(3, 3)).not.toThrow();
    expect(() => assertVersion(undefined, 9)).not.toThrow();
    expect(() => assertVersion(2, 3)).toThrowError(/modified by another request/);
    expect(() => assertVersion(-1, 0)).toThrowError(DomainError);
  });

  it('types the states the API accepts', () => {
    const states: OrderState[] = [...ORDER_STATES];
    expect(states).toHaveLength(7);
  });
});
