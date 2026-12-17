/**
 * Reservation expiry policy (spec 06). A worker scans due reservations, locks the
 * order, and releases exactly once. A payment that is in flight or in an unknown
 * state keeps its reservation until reconciliation says it is safe to release.
 */
export const DEFAULT_RESERVATION_TTL_SECONDS = 15 * 60;

export type PaymentSafety = 'DEFINITELY_UNPAID' | 'IN_FLIGHT' | 'CAPTURED' | 'UNKNOWN';

export type ExpiryDecision =
  | { readonly action: 'RELEASE'; readonly reason: string }
  | { readonly action: 'HOLD'; readonly reason: string }
  | { readonly action: 'EXCEPTION'; readonly reason: string };

export function decideReservationExpiry(input: {
  readonly state: string;
  readonly expiresAt: Date;
  readonly now: Date;
  readonly paymentSafety: PaymentSafety;
  readonly reservationState: 'ACTIVE' | 'CONSUMED' | 'RELEASED';
}): ExpiryDecision {
  if (input.reservationState !== 'ACTIVE') {
    return { action: 'HOLD', reason: `Reservation is already ${input.reservationState}` };
  }
  if (input.state !== 'PENDING_PAYMENT') {
    return { action: 'HOLD', reason: `Order is ${input.state}; expiry only applies to PENDING_PAYMENT` };
  }
  if (input.expiresAt.getTime() > input.now.getTime()) {
    return { action: 'HOLD', reason: 'Reservation has not expired yet' };
  }
  switch (input.paymentSafety) {
    case 'DEFINITELY_UNPAID':
      return { action: 'RELEASE', reason: 'Reservation expired with no payment' };
    case 'IN_FLIGHT':
    case 'UNKNOWN':
      return { action: 'HOLD', reason: `Payment is ${input.paymentSafety}; reconcile before releasing stock` };
    case 'CAPTURED':
      // A late capture after release must not silently fulfill: refund and alert.
      return {
        action: 'EXCEPTION',
        reason: 'Payment captured after the reservation expired; refund idempotently and alert a manager',
      };
  }
}

export function reservationExpiresAt(now: Date, ttlSeconds = DEFAULT_RESERVATION_TTL_SECONDS): Date {
  return new Date(now.getTime() + ttlSeconds * 1000);
}
