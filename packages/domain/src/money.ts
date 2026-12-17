/**
 * Money is stored and computed as integer minor units (spec 04: "integer minor-unit
 * money values (BIGINT with explicit safe serialization)"). bigint internally so a
 * large order total can never silently lose precision; JSON always carries a string.
 */
import { validationFailed } from './errors';

export type Minor = bigint;

export const ZERO_MINOR: Minor = 0n;

export function toMinor(value: bigint | number | string): Minor {
  if (typeof value === 'bigint') {
    assertNonNegativeInteger(value);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw validationFailed('money amount must be a safe integer in minor units', { value });
    }
    assertNonNegativeInteger(BigInt(value));
    return BigInt(value);
  }
  if (!/^\d{1,19}$/.test(value)) {
    throw validationFailed('money amount must be a decimal integer string', { value });
  }
  return assertNonNegativeInteger(BigInt(value));
}

export function assertNonNegativeInteger(value: bigint): Minor {
  if (value < 0n) throw validationFailed('money amount cannot be negative', { value: value.toString() });
  return value;
}

/** Explicit serialization: JSON never sees a bigint (JSON.stringify would throw). */
export function serializeMinor(value: Minor): string {
  return assertNonNegativeInteger(value).toString();
}

export function lineTotalMinor(unitPriceMinor: Minor, quantity: number): Minor {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw validationFailed('line quantity must be a positive integer', { quantity });
  }
  return assertNonNegativeInteger(unitPriceMinor) * BigInt(quantity);
}

export function sumMinor(values: readonly Minor[]): Minor {
  let total = 0n;
  for (const value of values) total += assertNonNegativeInteger(value);
  return total;
}

export function addMinor(a: Minor, b: Minor): Minor {
  return assertNonNegativeInteger(a + b);
}

export function subtractMinor(a: Minor, b: Minor): Minor {
  const result = a - b;
  if (result < 0n) throw validationFailed('subtraction would produce a negative amount');
  return result;
}

export function maxMinor(a: Minor, b: Minor): Minor {
  return a > b ? a : b;
}
