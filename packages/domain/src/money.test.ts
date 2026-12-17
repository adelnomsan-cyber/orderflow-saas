import { describe, expect, it } from 'vitest';
import { lineTotalMinor, serializeMinor, subtractMinor, sumMinor, toMinor } from './money';

describe('money in minor units', () => {
  it('parses integers, strings and bigints', () => {
    expect(toMinor(1250)).toBe(1250n);
    expect(toMinor('1250')).toBe(1250n);
    expect(toMinor(1250n)).toBe(1250n);
  });

  it('rejects floats, negatives and non-numeric strings', () => {
    expect(() => toMinor(12.5)).toThrowError(/safe integer/);
    expect(() => toMinor(-1)).toThrowError(/negative/);
    expect(() => toMinor('12.50')).toThrowError(/decimal integer string/);
    expect(() => toMinor('abc')).toThrowError(/decimal integer string/);
  });

  it('serializes as a string so JSON never sees a bigint', () => {
    expect(serializeMinor(9007199254740993n)).toBe('9007199254740993');
    expect(JSON.parse(JSON.stringify({ total: serializeMinor(1234n) }))).toEqual({ total: '1234' });
  });

  it('computes line totals and sums server-side', () => {
    expect(lineTotalMinor(1999n, 3)).toBe(5997n);
    expect(sumMinor([100n, 200n, 300n])).toBe(600n);
    expect(() => lineTotalMinor(100n, 0)).toThrowError(/positive integer/);
  });

  it('refuses a subtraction that would go negative', () => {
    expect(subtractMinor(500n, 200n)).toBe(300n);
    expect(() => subtractMinor(200n, 500n)).toThrowError(/negative/);
  });
});
