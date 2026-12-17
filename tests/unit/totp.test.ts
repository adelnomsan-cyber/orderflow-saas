import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hotp,
  normalizeRecoveryCode,
  otpauthUri,
  totp,
  verifyTotp,
} from '@orderflow/domain';

/**
 * RFC 6238 Appendix B test vectors. The shared secret there is the ASCII string
 * "12345678901234567890", which is 20 bytes, and the table is 8 digits over SHA-1.
 */
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
const RFC_VECTORS: { at: number; code: string }[] = [
  { at: 59, code: '94287082' },
  { at: 1111111109, code: '07081804' },
  { at: 1111111111, code: '14050471' },
  { at: 1234567890, code: '89005924' },
  { at: 2000000000, code: '69279037' },
  { at: 20000000000, code: '65353130' },
];

/** RFC 4226 Appendix D: the same secret, 6 digits, counters 0 to 9. */
const HOTP_VECTORS = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];

describe('base32', () => {
  it('round-trips bytes, with and without padding', () => {
    const bytes = Buffer.from('a secret worth keeping', 'utf8');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(base32Decode(base32Encode(bytes).toLowerCase())).toEqual(bytes);
  });

  it('rejects a character outside the alphabet', () => {
    expect(() => base32Decode('ABC1')).toThrow(/invalid base32/);
  });
});

describe('HOTP (RFC 4226)', () => {
  it('matches the appendix D vectors', () => {
    for (const [counter, expected] of HOTP_VECTORS.entries()) {
      expect(hotp(RFC_SECRET, counter, 6)).toBe(expected);
    }
  });
});

describe('TOTP (RFC 6238)', () => {
  it('matches the appendix B vectors', () => {
    for (const vector of RFC_VECTORS) {
      expect(totp(RFC_SECRET, vector.at * 1000, { digits: 8 })).toBe(vector.code);
    }
  });

  it('accepts the current step and one step either side, and nothing further', () => {
    const now = 1_700_000_000_000;
    const code = totp(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, code, { at: now })).toBe(true);
    expect(verifyTotp(RFC_SECRET, code, { at: now + 30_000 })).toBe(true);
    expect(verifyTotp(RFC_SECRET, code, { at: now + 60_000 })).toBe(false);
    expect(verifyTotp(RFC_SECRET, code, { at: now + 90_000 })).toBe(false);
  });

  it('refuses a code of the wrong shape instead of comparing it', () => {
    const now = Date.now();
    expect(verifyTotp(RFC_SECRET, '12345', { at: now })).toBe(false);
    expect(verifyTotp(RFC_SECRET, 'abcdef', { at: now })).toBe(false);
    expect(verifyTotp(RFC_SECRET, '', { at: now })).toBe(false);
  });

  it('generates a secret an authenticator can use', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = otpauthUri({ secret, account: 'owner@northwind.demo', issuer: 'OrderFlow' });
    expect(uri.startsWith('otpauth://totp/OrderFlow%3Aowner%40northwind.demo?')).toBe(true);
    expect(new URL(uri).searchParams.get('secret')).toBe(secret);
    expect(new URL(uri).searchParams.get('issuer')).toBe('OrderFlow');
    expect(new URL(uri).searchParams.get('period')).toBe('30');
  });
});

describe('recovery codes', () => {
  it('makes distinct, unambiguous codes and normalizes what a user types', () => {
    const codes = generateRecoveryCodes(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeRecoveryCode(codes[0]!.toUpperCase())).toBe(normalizeRecoveryCode(codes[0]!));
    expect(normalizeRecoveryCode(' ABCDE-FGHJK ')).toBe('abcdefghjk');
  });
});
