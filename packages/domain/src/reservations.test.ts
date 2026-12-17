import { describe, expect, it } from 'vitest';
import { decideReservationExpiry, reservationExpiresAt } from './reservations';

describe('reservation expiry (AC-07)', () => {
  const past = new Date('2026-12-17T09:00:00.000Z');
  const now = new Date('2026-12-17T10:00:00.000Z');
  const base = { state: 'PENDING_PAYMENT', expiresAt: past, now, reservationState: 'ACTIVE' as const };

  it('releases an expired reservation with no payment', () => {
    expect(decideReservationExpiry({ ...base, paymentSafety: 'DEFINITELY_UNPAID' })).toEqual({
      action: 'RELEASE',
      reason: 'Reservation expired with no payment',
    });
  });

  it('holds while a payment is in flight or unknown', () => {
    expect(decideReservationExpiry({ ...base, paymentSafety: 'IN_FLIGHT' }).action).toBe('HOLD');
    expect(decideReservationExpiry({ ...base, paymentSafety: 'UNKNOWN' }).action).toBe('HOLD');
  });

  it('raises a refund exception for a late capture instead of fulfilling', () => {
    expect(decideReservationExpiry({ ...base, paymentSafety: 'CAPTURED' }).action).toBe('EXCEPTION');
  });

  it('does not touch a reservation that is not due, not pending, or already closed', () => {
    expect(
      decideReservationExpiry({ ...base, expiresAt: new Date('2026-12-17T10:15:00.000Z'), paymentSafety: 'DEFINITELY_UNPAID' })
        .action,
    ).toBe('HOLD');
    expect(decideReservationExpiry({ ...base, state: 'PAID', paymentSafety: 'DEFINITELY_UNPAID' }).action).toBe('HOLD');
    expect(
      decideReservationExpiry({ ...base, reservationState: 'RELEASED', paymentSafety: 'DEFINITELY_UNPAID' }).action,
    ).toBe('HOLD');
  });

  it('defaults to a 15 minute TTL', () => {
    expect(reservationExpiresAt(now).toISOString()).toBe('2026-12-17T10:15:00.000Z');
  });
});
