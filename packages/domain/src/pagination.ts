/**
 * Stable cursor pagination on (created_at, id) (spec 09): default 25, max 100.
 * The cursor is opaque to clients: base64url of a compact JSON tuple.
 */
import { validationFailed } from './errors';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export interface Cursor {
  readonly createdAt: string;
  readonly id: string;
}

export interface PageRequest {
  readonly limit: number;
  readonly cursor?: Cursor;
}

export function normalizeLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PAGE_SIZE;
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    throw validationFailed('limit must be a positive integer', { raw });
  }
  return Math.min(parsed, MAX_PAGE_SIZE);
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id]), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw validationFailed('cursor is not a valid pagination cursor');
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
    throw validationFailed('cursor is not a valid pagination cursor');
  }
  const createdAt = parsed[0];
  const id = parsed[1];
  if (Number.isNaN(Date.parse(createdAt))) throw validationFailed('cursor timestamp is invalid');
  return { createdAt, id };
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** Build a page from a rows list fetched with limit + 1 (the extra row proves there is more). */
export function buildPage<T extends { createdAt: Date | string; id: string }>(
  rows: readonly T[],
  limit: number,
): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  if (!hasMore || !last) return { items, nextCursor: null };
  return {
    items,
    nextCursor: encodeCursor({
      createdAt: typeof last.createdAt === 'string' ? last.createdAt : last.createdAt.toISOString(),
      id: last.id,
    }),
  };
}
