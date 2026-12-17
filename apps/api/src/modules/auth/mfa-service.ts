import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { Repositories } from '@orderflow/db';
import {
  conflict,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  notFound,
  otpauthUri,
  verifyTotp,
} from '@orderflow/domain';
import { unauthenticated } from '../../core/errors';

export interface MfaServiceOptions {
  /** Key material for the secret's AES-256-GCM encryption. Any length; it is hashed first. */
  readonly encryptionKey: string;
  readonly issuer: string;
  /** Injected so tests can pin the clock. */
  readonly now?: () => Date;
}

export interface MfaStatus {
  readonly enabled: boolean;
  readonly confirmedAt: string | null;
  readonly recoveryCodesRemaining: number;
}

/**
 * Two-factor authentication for privileged accounts (P2, FR-10).
 *
 * The TOTP secret is written once, encrypted with AES-256-GCM, and never leaves the server
 * again: enrolment returns it inside the otpauth URI the authenticator scans, and every later
 * endpoint can only verify against it or delete it. There is no read path, by design, so a
 * compromised session cannot exfiltrate the second factor.
 *
 * Recovery codes are stored as HMACs and marked used rather than deleted, so the remaining
 * count is honest and a code cannot be replayed.
 */
export class MfaService {
  private readonly key: Buffer;
  private readonly now: () => Date;

  constructor(private readonly options: MfaServiceOptions) {
    this.key = createHash('sha256').update(options.encryptionKey).digest();
    this.now = options.now ?? (() => new Date());
  }

  async status(repos: Repositories, userId: string): Promise<MfaStatus> {
    const record = await repos.mfa.findByUser(userId);
    const codes = await repos.recoveryCodes.listByUser(userId);
    return {
      enabled: Boolean(record?.confirmedAt),
      confirmedAt: record?.confirmedAt ? record.confirmedAt.toISOString() : null,
      recoveryCodesRemaining: codes.filter((code) => !code.usedAt).length,
    };
  }

  /** Starts enrolment: a new secret and ten recovery codes. The secret is shown exactly once. */
  async enroll(repos: Repositories, user: { id: string; email: string }): Promise<{ otpauthUrl: string; recoveryCodes: string[] }> {
    const existing = await repos.mfa.findByUser(user.id);
    if (existing?.confirmedAt) throw conflict('Two-factor authentication is already on for this account');
    const secret = generateTotpSecret();
    await repos.mfa.upsert(user.id, this.encrypt(secret));
    const recoveryCodes = generateRecoveryCodes();
    await repos.recoveryCodes.replaceAll(
      user.id,
      recoveryCodes.map((code) => this.hashRecoveryCode(user.id, code)),
    );
    return {
      otpauthUrl: otpauthUri({ secret, account: user.email, issuer: this.options.issuer }),
      recoveryCodes,
    };
  }

  /** Confirms enrolment with a code from the app. Only then is the factor enforced. */
  async confirm(repos: Repositories, userId: string, code: string): Promise<MfaStatus> {
    const record = await repos.mfa.findByUser(userId);
    if (!record) throw notFound('No two-factor enrolment to confirm');
    if (record.confirmedAt) throw conflict('Two-factor authentication is already on for this account');
    if (!verifyTotp(this.decrypt(record.secretCiphertext), code, { at: this.now() })) {
      throw unauthenticated('That code is not valid');
    }
    await repos.mfa.confirm(userId);
    return this.status(repos, userId);
  }

  /**
   * Checks a second factor: a current TOTP, or an unused recovery code which is then spent.
   * Returns which one was used so the caller can tell the user when a recovery code was consumed.
   */
  async verifySecondFactor(repos: Repositories, userId: string, code: string): Promise<'totp' | 'recovery'> {
    const record = await repos.mfa.findByUser(userId);
    if (!record?.confirmedAt) throw conflict('Two-factor authentication is not on for this account');
    if (verifyTotp(this.decrypt(record.secretCiphertext), code, { at: this.now() })) return 'totp';

    const hash = this.hashRecoveryCode(userId, code);
    const codes = await repos.recoveryCodes.listByUser(userId);
    const match = codes.find((candidate) => candidate.codeHash === hash && !candidate.usedAt);
    if (!match) throw unauthenticated('That code is not valid');
    await repos.recoveryCodes.markUsed(match.id);
    return 'recovery';
  }

  /** Turning it off needs a working second factor, so a stolen session cannot remove it. */
  async disable(repos: Repositories, userId: string, code: string): Promise<void> {
    await this.verifySecondFactor(repos, userId, code);
    await repos.mfa.delete(userId);
    await repos.recoveryCodes.replaceAll(userId, []);
  }

  private encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${ciphertext.toString('base64')}`;
  }

  private decrypt(payload: string): string {
    const [version, ivPart, tagPart, dataPart] = payload.split('.');
    if (version !== 'v1' || !ivPart || !tagPart || !dataPart) {
      throw new Error('stored two-factor secret is not in the expected format');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivPart, 'base64'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64')), decipher.final()]).toString('utf8');
  }

  private hashRecoveryCode(userId: string, code: string): string {
    return createHmac('sha256', this.key).update(`${userId}:${normalizeRecoveryCode(code)}`).digest('hex');
  }
}
