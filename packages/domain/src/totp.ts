import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time passwords (RFC 6238) over HOTP (RFC 4226), which is what every
 * authenticator app speaks. Implemented here rather than pulled in as a dependency so the
 * algorithm, the window and the comparison are all visible and testable against the RFC's own
 * vectors.
 */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error(`invalid base32 character: ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A fresh shared secret, base32 encoded the way an authenticator app expects it. */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

/** HOTP (RFC 4226) for an explicit counter. */
export function hotp(secret: string, counter: number, digits = 6): string {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(buffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

export const TOTP_STEP_SECONDS = 30;

export function totpCounter(at: Date | number, stepSeconds = TOTP_STEP_SECONDS): number {
  const seconds = at instanceof Date ? Math.floor(at.getTime() / 1000) : Math.floor(at / 1000);
  return Math.floor(seconds / stepSeconds);
}

/** TOTP (RFC 6238) for a moment in time. */
export function totp(secret: string, at: Date | number = Date.now(), options: { stepSeconds?: number; digits?: number } = {}): string {
  return hotp(secret, totpCounter(at, options.stepSeconds ?? TOTP_STEP_SECONDS), options.digits ?? 6);
}

/**
 * Checks a code against the current step and, by default, one step either side for clock skew.
 * The comparison is timing safe, and the code is compared as text so a shorter or longer code
 * can never match.
 */
export function verifyTotp(
  secret: string,
  code: string,
  options: { at?: Date | number; stepSeconds?: number; digits?: number; window?: number } = {},
): boolean {
  const digits = options.digits ?? 6;
  const stepSeconds = options.stepSeconds ?? TOTP_STEP_SECONDS;
  const candidate = code.replace(/\s+/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(candidate)) return false;
  const counter = totpCounter(options.at ?? Date.now(), stepSeconds);
  const window = options.window ?? 1;
  const expected = Buffer.from(candidate);
  let matched = false;
  for (let offset = -window; offset <= window; offset += 1) {
    const computed = Buffer.from(hotp(secret, counter + offset, digits));
    if (computed.length === expected.length && timingSafeEqual(computed, expected)) matched = true;
  }
  return matched;
}

/** The URI an authenticator app scans. This is the only place the secret is ever shown. */
export function otpauthUri(input: { secret: string; account: string; issuer: string; digits?: number; stepSeconds?: number }): string {
  const label = encodeURIComponent(`${input.issuer}:${input.account}`);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(input.digits ?? 6),
    period: String(input.stepSeconds ?? TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Human-friendly recovery codes: ten characters in two groups, unambiguous alphabet. */
export function generateRecoveryCodes(count = 10): string[] {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const codes: string[] = [];
  while (codes.length < count) {
    const bytes = randomBytes(10);
    let code = '';
    for (const byte of bytes) code += alphabet[byte % alphabet.length];
    const formatted = `${code.slice(0, 5)}-${code.slice(5)}`;
    if (!codes.includes(formatted)) codes.push(formatted);
  }
  return codes;
}

/** Recovery codes are compared and stored without case or dashes mattering. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}
