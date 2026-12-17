import { describe, expect, it } from 'vitest';
import { buildPage, decodeCursor, encodeCursor, normalizeLimit, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination';

describe('cursor pagination', () => {
  it('defaults to 25 and clamps to 100', () => {
    expect(normalizeLimit(undefined)).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit('')).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit('10')).toBe(10);
    expect(normalizeLimit(500)).toBe(MAX_PAGE_SIZE);
    expect(() => normalizeLimit('0')).toThrowError(/positive integer/);
    expect(() => normalizeLimit('abc')).toThrowError(/positive integer/);
  });

  it('round-trips a cursor', () => {
    const cursor = { createdAt: '2026-12-17T10:00:00.000Z', id: '01J0ORDER' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('rejects a malformed cursor', () => {
    expect(() => decodeCursor('not-base64-json')).toThrowError(/not a valid pagination cursor/);
    expect(() => decodeCursor(Buffer.from('[1,2]').toString('base64url'))).toThrowError(/not a valid/);
    expect(() => decodeCursor(Buffer.from('["nope","id"]').toString('base64url'))).toThrowError(/timestamp is invalid/);
  });

  it('returns a next cursor only when more rows exist', () => {
    const rows = [
      { id: 'a', createdAt: '2026-12-17T10:00:00.000Z' },
      { id: 'b', createdAt: '2026-12-17T09:00:00.000Z' },
    ];
    const page = buildPage(rows, 1);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeCursor(page.nextCursor as string)).toEqual({ createdAt: rows[0]!.createdAt, id: 'a' });
    expect(buildPage(rows, 5).nextCursor).toBeNull();
  });
});
