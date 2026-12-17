/**
 * Idempotency-Key semantics (spec 09): same key + same request returns the original
 * result, same key + different request returns 409, a pending key returns a retryable
 * response. Keys are scoped to tenant/actor/operation.
 */
import { createHash } from 'node:crypto';
import { DomainError } from './errors';

export type IdempotencyState = 'PENDING' | 'COMPLETED';

export interface StoredIdempotency {
  readonly key: string;
  readonly requestHash: string;
  readonly state: IdempotencyState;
  readonly responseRef?: string;
}

export type IdempotencyDecision =
  | { readonly kind: 'NEW' }
  | { readonly kind: 'REPLAY'; readonly responseRef: string }
  | { readonly kind: 'IN_PROGRESS' }
  | { readonly kind: 'CONFLICT' };

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
  return `{${entries.join(',')}}`;
}

export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

export function classifyIdempotency(
  stored: StoredIdempotency | null,
  requestHash: string,
): IdempotencyDecision {
  if (!stored) return { kind: 'NEW' };
  if (stored.requestHash !== requestHash) return { kind: 'CONFLICT' };
  if (stored.state === 'PENDING') return { kind: 'IN_PROGRESS' };
  if (!stored.responseRef) return { kind: 'IN_PROGRESS' };
  return { kind: 'REPLAY', responseRef: stored.responseRef };
}

export function idempotencyConflictError(): DomainError {
  return new DomainError(
    'IDEMPOTENCY_CONFLICT',
    'This Idempotency-Key was already used with a different request body',
  );
}

export function idempotencyInProgressError(): DomainError {
  return new DomainError(
    'IDEMPOTENCY_IN_PROGRESS',
    'A request with this Idempotency-Key is still being processed; retry shortly',
  );
}
