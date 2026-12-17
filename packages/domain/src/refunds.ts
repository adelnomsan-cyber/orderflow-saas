/**
 * Refund ceiling (spec 07): total pending + succeeded refunds can never exceed the
 * captured amount, and the check runs while the payment row is locked.
 */
import { DomainError, validationFailed } from './errors';

export const REFUND_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export interface RefundLedger {
  readonly capturedMinor: bigint;
  readonly refunds: readonly { readonly amountMinor: bigint; readonly status: RefundStatus }[];
}

export function committedRefundMinor(ledger: RefundLedger): bigint {
  return ledger.refunds
    .filter((refund) => refund.status === 'PENDING' || refund.status === 'SUCCEEDED')
    .reduce((total, refund) => total + refund.amountMinor, 0n);
}

export function remainingRefundableMinor(ledger: RefundLedger): bigint {
  const remaining = ledger.capturedMinor - committedRefundMinor(ledger);
  return remaining > 0n ? remaining : 0n;
}

export function assertRefundWithinCaptured(ledger: RefundLedger, requestedMinor: bigint): void {
  if (requestedMinor <= 0n) {
    throw validationFailed('A refund amount must be positive', { requested: requestedMinor.toString() });
  }
  if (ledger.capturedMinor <= 0n) {
    throw new DomainError('REFUND_EXCEEDS_CAPTURED', 'Nothing has been captured for this payment');
  }
  const remaining = remainingRefundableMinor(ledger);
  if (requestedMinor > remaining) {
    throw new DomainError('REFUND_EXCEEDS_CAPTURED', 'Refund exceeds the remaining captured amount', {
      requested: requestedMinor.toString(),
      remaining: remaining.toString(),
      captured: ledger.capturedMinor.toString(),
    });
  }
}
