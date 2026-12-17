import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { unauthenticated } from '../core/errors';

export interface AccessTokenClaims {
  readonly userId: string;
  readonly email: string;
  readonly sessionId: string;
}

export interface TokenServiceConfig {
  readonly secret: string;
  readonly issuer: string;
  readonly audience: string;
  readonly accessTtlSeconds: number;
}

/**
 * Short-lived signed access token plus an opaque refresh token that is only ever stored
 * hashed (spec 09). Algorithm, issuer, audience and expiry are all checked on verify.
 */
export class TokenService {
  private readonly key: Uint8Array;

  constructor(private readonly config: TokenServiceConfig) {
    this.key = new TextEncoder().encode(config.secret);
  }

  async signAccessToken(claims: AccessTokenClaims): Promise<string> {
    return new SignJWT({ email: claims.email, sid: claims.sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setIssuedAt()
      .setExpirationTime(`${this.config.accessTtlSeconds}s`)
      .sign(this.key);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: this.config.issuer,
        audience: this.config.audience,
      });
      const userId = payload.sub;
      const email = payload.email;
      const sessionId = payload.sid;
      if (typeof userId !== 'string' || typeof email !== 'string' || typeof sessionId !== 'string') {
        throw unauthenticated('Malformed access token');
      }
      return { userId, email, sessionId };
    } catch {
      throw unauthenticated('Access token is invalid or expired');
    }
  }

  /**
   * The token handed back when a password is right but the second factor is missing. It proves
   * only "this person passed the password step", expires in five minutes, and is rejected by
   * verifyAccessToken because it carries no session.
   */
  async signMfaToken(userId: string): Promise<string> {
    return new SignJWT({ purpose: 'mfa' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(this.key);
  }

  async verifyMfaToken(token: string): Promise<{ userId: string }> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: this.config.issuer,
        audience: this.config.audience,
      });
      if (payload.purpose !== 'mfa' || typeof payload.sub !== 'string') throw unauthenticated('Not a two-factor token');
      return { userId: payload.sub };
    } catch {
      throw unauthenticated('Two-factor challenge is invalid or expired');
    }
  }

  issueRefreshToken(): { token: string; tokenHash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, tokenHash: this.hashRefreshToken(token) };
  }

  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  issueOpaqueToken(): { token: string; tokenHash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
  }
}
