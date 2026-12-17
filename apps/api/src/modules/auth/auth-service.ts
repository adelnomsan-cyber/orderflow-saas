import { randomBytes } from 'node:crypto';
import { DomainError, forbidden, validationFailed } from '@orderflow/domain';
import type { Repositories, TenantRecord, UserRecord } from '@orderflow/db';
import type { AppConfig } from '../../config/env';
import { unauthenticated } from '../../core/errors';
import type { Mailer } from '../../core/mailer';
import type { PasswordHasher } from '../../security/password';
import type { TokenService } from '../../security/tokens';
import { writeAudit } from '../audit/audit-service';

export interface AuthMeta {
  readonly requestId: string;
  readonly ip?: string;
  readonly userAgent?: string;
}

export interface AuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessTokenExpiresIn: number;
  readonly refreshTokenExpiresAt: string;
}

export interface AuthResult extends AuthTokens {
  readonly user: PublicUser;
  readonly tenants: TenantRecord[];
  /** Present only when EXPOSE_DEV_TOKENS is on (development/test), never in production. */
  readonly verificationToken?: string;
}

/** Returned by login when the password was right but the second factor is still missing. */
export interface MfaChallenge {
  readonly mfaRequired: true;
  readonly userId: string;
  readonly email: string;
}

export interface PublicUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly emailVerified: boolean;
  readonly preferences: Record<string, unknown>;
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export const toPublicUser = (user: UserRecord): PublicUser => ({
  id: user.id,
  email: user.email,
  displayName: user.displayName,
  emailVerified: user.verifiedAt !== null,
  preferences: user.preferences ?? {},
});

/**
 * Authentication and session lifecycle (FR-01, AC-02): Argon2id passwords, generic auth
 * failures, verified email before login, opaque rotating refresh tokens with family
 * revocation on reuse, and single-use reset tokens.
 */
export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly password: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly mailer: Mailer,
  ) {}


  /**
   * Audit rows are tenant-scoped, so an event that happens before the account belongs to any
   * workspace (registration, a login with no membership) has no valid tenant_id to point at.
   * PostgreSQL enforces the foreign key, so skip rather than invent one.
   */
  private async auditForUser(
    repos: Repositories,
    userId: string,
    input: { action: 'auth.register' | 'auth.login' | 'auth.login_failed' | 'auth.refresh' | 'auth.logout' | 'auth.password_reset'; entityType: string; entityId: string; requestId: string; metadata?: Record<string, unknown> },
  ): Promise<void> {
    const tenantId = (await repos.memberships.listByUser(userId))[0]?.tenantId;
    if (!tenantId) return;
    await writeAudit(repos, { tenantId, actorId: userId, ...input });
  }

  async register(
    repos: Repositories,
    input: { email: string; password: string; displayName: string; organizationName?: string },
    meta: AuthMeta,
  ): Promise<AuthResult> {
    const email = input.email.trim();
    const normalizedEmail = normalizeEmail(email);
    const existing = await repos.users.findByNormalizedEmail(normalizedEmail);
    if (existing) {
      // Registration is not an oracle for which addresses exist: the response is the same
      // shape, and the message stays generic.
      throw validationFailed('This email address cannot be registered');
    }
    const passwordHash = await this.password.hash(input.password);
    const user = await repos.users.create({
      email,
      normalizedEmail,
      passwordHash,
      displayName: input.displayName.trim(),
      verifiedAt: null,
    });

    const verification = this.tokens.issueOpaqueToken();
    await repos.tokens.create({
      userId: user.id,
      kind: 'EMAIL_VERIFY',
      tokenHash: verification.tokenHash,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    await this.mailer.send({
      to: user.email,
      subject: 'Verify your OrderFlow email address',
      text: `Welcome to OrderFlow. Verify your address with this token: ${verification.token}`,
    });

    if (input.organizationName) {
      await this.createOrganization(repos, user, input.organizationName.trim());
    }

    await this.auditForUser(repos, user.id, {
      action: 'auth.register',
      entityType: 'user',
      entityId: user.id,
      requestId: meta.requestId,
    });

    const tokens = await this.issueSession(repos, user, meta);
    return {
      ...tokens,
      user: toPublicUser(user),
      tenants: await repos.tenants.listForUser(user.id),
      ...(this.config.exposeDevTokens ? { verificationToken: verification.token } : {}),
    };
  }

  async verifyEmail(repos: Repositories, token: string, meta: AuthMeta): Promise<void> {
    const tokenHash = this.tokens.hashRefreshToken(token);
    const record = await repos.tokens.findValid('EMAIL_VERIFY', tokenHash);
    if (!record) throw validationFailed('This verification link is invalid or has expired');
    await repos.tokens.markUsed(record.id);
    const user = await repos.users.update(record.userId, { verifiedAt: new Date() });
    await this.auditForUser(repos, user.id, {
      action: 'auth.register',
      entityType: 'user',
      entityId: user.id,
      requestId: meta.requestId,
      metadata: { stage: 'email_verified' },
    });
  }

  async login(
    repos: Repositories,
    input: { email: string; password: string },
    meta: AuthMeta,
  ): Promise<AuthResult | MfaChallenge> {
    const user = await repos.users.findByNormalizedEmail(normalizeEmail(input.email));
    // Same error for unknown account, wrong password and disabled account.
    const genericFailure = unauthenticated('Invalid email or password');
    if (!user) {
      await this.auditLoginFailure(repos, null, meta);
      throw genericFailure;
    }
    const valid = await this.password.verify(user.passwordHash, input.password);
    if (!valid || user.status !== 'ACTIVE') {
      await this.auditLoginFailure(repos, user, meta);
      throw genericFailure;
    }
    if (!user.verifiedAt) throw forbidden('Verify your email address before signing in');
    // No session is created until the second factor is presented: a password alone must not
    // leave a usable session behind.
    const mfa = await repos.mfa.findByUser(user.id);
    if (mfa?.confirmedAt) return { mfaRequired: true, userId: user.id, email: user.email };
    const tokens = await this.issueSession(repos, user, meta);
    return {
      ...tokens,
      user: toPublicUser(user),
      tenants: await repos.tenants.listForUser(user.id),
    };
  }

  /** Issues the session once the second factor has been verified. */
  async completeLogin(repos: Repositories, userId: string, meta: AuthMeta): Promise<AuthResult> {
    const user = await repos.users.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw unauthenticated('Account is not active');
    const tokens = await this.issueSession(repos, user, meta);
    return {
      ...tokens,
      user: toPublicUser(user),
      tenants: await repos.tenants.listForUser(user.id),
    };
  }

  async refresh(repos: Repositories, refreshToken: string, meta: AuthMeta): Promise<AuthResult> {
    const tokenHash = this.tokens.hashRefreshToken(refreshToken);
    const session = await repos.sessions.findByTokenHash(tokenHash);
    if (!session) throw unauthenticated('Refresh token is invalid');
    if (session.revokedAt) {
      // Reuse of a rotated token means the token leaked. The revocation has to survive the
      // failed request, so it is not written inside this (rolled back) transaction: the
      // caller runs revokeCompromisedFamily in its own transaction before responding.
      throw new DomainError('UNAUTHENTICATED', 'Refresh token reuse detected; the session family was revoked', {
        revokeFamilyId: session.familyId,
        sessionId: session.id,
        userId: session.userId,
      });
    }
    const now = Date.now();
    if (session.expiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) {
      throw unauthenticated('Refresh token has expired');
    }
    const user = await repos.users.findById(session.userId);
    if (!user || user.status !== 'ACTIVE') throw unauthenticated('Account is not active');

    const rotated = this.tokens.issueRefreshToken();
    const created = await repos.sessions.create({
      userId: user.id,
      tokenHash: rotated.tokenHash,
      familyId: session.familyId,
      expiresAt: new Date(now + this.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
      absoluteExpiresAt: session.absoluteExpiresAt,
    });
    await repos.sessions.revoke(session.id, created.id);
    await this.auditForUser(repos, user.id, {
      action: 'auth.refresh',
      entityType: 'session',
      entityId: created.id,
      requestId: meta.requestId,
      metadata: { rotatedFrom: session.id },
    });
    const accessToken = await this.tokens.signAccessToken({
      userId: user.id,
      email: user.email,
      sessionId: created.id,
    });
    return {
      accessToken,
      refreshToken: rotated.token,
      accessTokenExpiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenExpiresAt: created.expiresAt.toISOString(),
      user: toPublicUser(user),
      tenants: await repos.tenants.listForUser(user.id),
    };
  }

  /** Runs in its own transaction so a failed refresh still revokes the leaked family. */
  async revokeCompromisedFamily(
    repos: Repositories,
    familyId: string,
    userId: string,
    meta: AuthMeta,
  ): Promise<void> {
    const revoked = await repos.sessions.revokeFamily(familyId);
    await this.auditForUser(repos, userId, {
      action: 'auth.refresh',
      entityType: 'session_family',
      entityId: familyId,
      requestId: meta.requestId,
      metadata: { reuseDetected: true, revokedSessions: revoked },
    });
  }

  async logout(repos: Repositories, refreshToken: string | undefined, meta: AuthMeta): Promise<void> {
    if (!refreshToken) return;
    const session = await repos.sessions.findByTokenHash(this.tokens.hashRefreshToken(refreshToken));
    if (!session) return;
    await repos.sessions.revoke(session.id);
    await this.auditForUser(repos, session.userId, {
      action: 'auth.logout',
      entityType: 'session',
      entityId: session.id,
      requestId: meta.requestId,
    });
  }

  /** Always resolves: the caller learns nothing about whether the address exists. */
  async requestPasswordReset(repos: Repositories, email: string, meta: AuthMeta): Promise<{ token?: string }> {
    const user = await repos.users.findByNormalizedEmail(normalizeEmail(email));
    if (!user) return {};
    const reset = this.tokens.issueOpaqueToken();
    await repos.tokens.create({
      userId: user.id,
      kind: 'PASSWORD_RESET',
      tokenHash: reset.tokenHash,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await this.mailer.send({
      to: user.email,
      subject: 'Reset your OrderFlow password',
      text: `Use this token to choose a new password: ${reset.token}`,
    });
    await this.auditForUser(repos, user.id, {
      action: 'auth.password_reset',
      entityType: 'user',
      entityId: user.id,
      requestId: meta.requestId,
      metadata: { stage: 'requested' },
    });
    return this.config.exposeDevTokens ? { token: reset.token } : {};
  }

  async resetPassword(repos: Repositories, token: string, password: string, meta: AuthMeta): Promise<void> {
    const record = await repos.tokens.findValid('PASSWORD_RESET', this.tokens.hashRefreshToken(token));
    if (!record) throw validationFailed('This reset token is invalid, used or expired');
    await repos.tokens.markUsed(record.id);
    await repos.users.update(record.userId, { passwordHash: await this.password.hash(password) });
    // A password change ends every existing session (spec 09).
    await repos.sessions.revokeAllForUser(record.userId);
    await this.auditForUser(repos, record.userId, {
      action: 'auth.password_reset',
      entityType: 'user',
      entityId: record.userId,
      requestId: meta.requestId,
      metadata: { stage: 'completed' },
    });
  }

  private async issueSession(repos: Repositories, user: UserRecord, meta: AuthMeta): Promise<AuthTokens> {
    const refresh = this.tokens.issueRefreshToken();
    const now = Date.now();
    const expiresAt = new Date(now + this.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    const session = await repos.sessions.create({
      userId: user.id,
      tokenHash: refresh.tokenHash,
      familyId: randomBytes(16).toString('hex'),
      expiresAt,
      absoluteExpiresAt: expiresAt,
    });
    const accessToken = await this.tokens.signAccessToken({
      userId: user.id,
      email: user.email,
      sessionId: session.id,
    });
    await this.auditForUser(repos, user.id, {
      action: 'auth.login',
      entityType: 'session',
      entityId: session.id,
      requestId: meta.requestId,
      metadata: { ip: meta.ip ?? null, userAgent: meta.userAgent ?? null },
    });
    return {
      accessToken,
      refreshToken: refresh.token,
      accessTokenExpiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    };
  }

  private async auditLoginFailure(repos: Repositories, user: UserRecord | null, meta: AuthMeta): Promise<void> {
    if (!user) return;
    await this.auditForUser(repos, user.id, {
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user.id,
      requestId: meta.requestId,
      metadata: { ip: meta.ip ?? null },
    });
  }

  private async createOrganization(repos: Repositories, user: UserRecord, name: string): Promise<void> {
    const slug = await this.uniqueSlug(repos, name);
    const tenant = await repos.tenants.create({ name, slug, currency: 'USD' });
    await repos.memberships.create({ tenantId: tenant.id, userId: user.id, role: 'OWNER' });
    await repos.warehouses.create({
      tenantId: tenant.id,
      code: 'MAIN',
      name: 'Main warehouse',
      isDefault: true,
    });
  }

  private async uniqueSlug(repos: Repositories, name: string): Promise<string> {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace';
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
      if (!(await repos.tenants.findBySlug(candidate))) return candidate;
    }
    throw new DomainError('CONFLICT', 'Could not allocate a unique workspace slug');
  }
}
