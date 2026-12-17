import { describe, expect, it } from 'vitest';
import { DomainError } from './errors';
import { assertRefundWithinCaptured, committedRefundMinor, remainingRefundableMinor } from './refunds';

describe('refund ceiling (AC-09)', () => {
  const ledger = (captured: bigint, refunds: { amountMinor: bigint; status: 'PENDING' | 'SUCCEEDED' | 'FAILED' }[]) => ({
    capturedMinor: captured,
    refunds,
  });

  it('counts pending and succeeded refunds against the capture, not failed ones', () => {
    expect(
      committedRefundMinor(
        ledger(1000n, [
          { amountMinor: 200n, status: 'SUCCEEDED' },
          { amountMinor: 300n, status: 'PENDING' },
          { amountMinor: 400n, status: 'FAILED' },
        ]),
      ),
    ).toBe(500n);
  });

  it('allows a refund up to the remaining captured amount', () => {
    const current = ledger(1000n, [{ amountMinor: 400n, status: 'SUCCEEDED' }]);
    expect(remainingRefundableMinor(current)).toBe(600n);
    expect(() => assertRefundWithinCaptured(current, 600n)).not.toThrow();
  });

  it('rejects concurrent refunds that would exceed the capture', () => {
    const current = ledger(1000n, [
      { amountMinor: 600n, status: 'SUCCEEDED' },
      { amountMinor: 400n, status: 'PENDING' },
    ]);
    expect(() => assertRefundWithinCaptured(current, 1n)).toThrowError(/exceeds the remaining captured amount/);
  });

  it('rejects a refund when nothing was captured', () => {
    expect(() => assertRefundWithinCaptured(ledger(0n, []), 100n)).toThrowError(/Nothing has been captured/);
  });

  it('rejects a non-positive refund', () => {
    expect(() => assertRefundWithinCaptured(ledger(100n, []), 0n)).toThrowError(DomainError);
  });
});
