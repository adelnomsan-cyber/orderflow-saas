import { DomainError } from '@orderflow/domain';
import type { Store } from '@orderflow/db';
import type { RequestHandler } from 'express';
import { unauthenticated } from '../core/errors';
import type { TokenService } from '../security/tokens';

/**
 * Verifies the bearer token and then re-checks the session row, so a revoked or rotated
 * refresh family cannot keep using an unexpired access token.
 */
export function authenticate(tokens: TokenService, store: Store): RequestHandler {
  return async (req, _res, next) => {
    try {
      const header = req.header('authorization');
      if (!header?.toLowerCase().startsWith('bearer ')) throw unauthenticated('Missing bearer token');
      const claims = await tokens.verifyAccessToken(header.slice(7).trim());
      const session = await store.repos.sessions.findById(claims.sessionId);
      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw unauthenticated('Session is no longer valid');
      }
      req.actor = { userId: claims.userId, email: claims.email, sessionId: claims.sessionId };
      next();
    } catch (error) {
      next(error instanceof DomainError ? error : unauthenticated());
    }
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.actor) return next(unauthenticated());
  next();
};
