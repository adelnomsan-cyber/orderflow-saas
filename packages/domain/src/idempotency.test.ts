import { describe, expect, it } from 'vitest';
import {
  classifyIdempotency,
  hashRequest,
  idempotencyConflictError,
  idempotencyInProgressError,
  stableStringify,
} from './idempotency';

describe('idempotency keys', () => {
  it('hashes the same body identically regardless of key order', () => {
    expect(hashRequest({ a: 1, b: 2 })).toBe(hashRequest({ b: 2, a: 1 }));
    expect(hashRequest({ a: 1 })).not.toBe(hashRequest({ a: 2 }));
  });

  it('ignores undefined fields so an absent optional does not change the hash', () => {
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('classifies a new key, a replay, a pending key and a conflict (AC-08)', () => {
    const hash = hashRequest({ amount: 100 });
    expect(classifyIdempotency(null, hash)).toEqual({ kind: 'NEW' });
    expect(
      classifyIdempotency({ key: 'k', requestHash: hash, state: 'COMPLETED', responseRef: 'pay_1' }, hash),
    ).toEqual({ kind: 'REPLAY', responseRef: 'pay_1' });
    expect(classifyIdempotency({ key: 'k', requestHash: hash, state: 'PENDING' }, hash)).toEqual({
      kind: 'IN_PROGRESS',
    });
    expect(classifyIdempotency({ key: 'k', requestHash: 'other', state: 'COMPLETED' }, hash)).toEqual({
      kind: 'CONFLICT',
    });
  });

  it('maps conflict and in-progress to 409 domain errors', () => {
    expect(idempotencyConflictError().httpStatus).toBe(409);
    expect(idempotencyInProgressError().code).toBe('IDEMPOTENCY_IN_PROGRESS');
  });
});
