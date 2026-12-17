import { Router, type CookieOptions } from 'express';
import { DomainError } from '@orderflow/domain';
import {
  forgotPasswordBody,
  loginBody,
  mfaCodeBody,
  mfaVerifyLoginBody,
  preferencesBody,
  refreshBody,
  registerBody,
  resetPasswordBody,
  verifyEmailBody,
} from '@orderflow/contracts';
import { authenticate, requireAuth } from '../middleware/auth';
import { parse } from '../core/validation';
import { requestMeta } from './context';
import type { Container } from '../container';

export const REFRESH_COOKIE = 'of_rt';

const cookieOptions = (container: Container): CookieOptions => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: container.config.NODE_ENV === 'production',
  path: '/api/v1/auth',
  maxAge: container.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
});

/** One place that writes the refresh cookie and the login response body. */
function sendSession(res: import('express').Response, container: Container, result: import('../modules/auth/auth-service').AuthResult): void {
  res.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(container));
  res.status(200).json({
    user: result.user,
    tenants: result.tenants.map((tenant) => ({ id: tenant.id, name: tenant.name, slug: tenant.slug, currency: tenant.currency })),
    accessToken: result.accessToken,
    expiresIn: result.accessTokenExpiresIn,
  });
}

/** Auth routes (FR-01). No tenant is involved, so these sit outside /tenants/:tenantId. */
export function authRouter(container: Container, authLimiter: import('express').RequestHandler): Router {
  const router = Router();
  const { store, config } = container;

  /**
   * Identity flows run with the system RLS context: a person may belong to several workspaces,
   * and registration, login, refresh and password reset happen before any tenant is chosen.
   * The audit rows they write still carry the resolved tenant id, and nothing here reads or
   * writes another module's business data.
   */
  const authTx = <T,>(fn: (repos: import('@orderflow/db').Repositories) => Promise<T>) =>
    store.transaction(fn, { system: true });

  router.post('/register', authLimiter, async (req, res) => {
    const body = parse(registerBody, req.body);
    const result = await authTx((repos) =>
      container.authService.register(
        repos,
        {
          email: body.email,
          password: body.password,
          displayName: body.displayName,
          ...(body.organizationName ? { organizationName: body.organizationName } : {}),
        },
        requestMeta(req),
      ),
    );
    res.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(container));
    res.status(201).json({
      user: result.user,
      tenants: result.tenants.map((tenant) => ({
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        currency: tenant.currency,
      })),
      accessToken: result.accessToken,
      expiresIn: result.accessTokenExpiresIn,
      ...(result.verificationToken ? { devVerificationToken: result.verificationToken } : {}),
    });
  });

  router.post('/verify-email', authLimiter, async (req, res) => {
    const body = parse(verifyEmailBody, req.body);
    await authTx((repos) => container.authService.verifyEmail(repos, body.token, requestMeta(req)));
    res.status(204).send();
  });

  router.post('/login', authLimiter, async (req, res) => {
    const body = parse(loginBody, req.body);
    const result = await authTx((repos) =>
      container.authService.login(repos, { email: body.email, password: body.password }, requestMeta(req)),
    );
    if ('mfaRequired' in result) {
      // The password was right; no session exists yet. The challenge token only proves that.
      const mfaToken = await container.tokens.signMfaToken(result.userId);
      res.status(401).json({
        error: {
          code: 'MFA_REQUIRED',
          message: 'Two-factor code required',
          requestId: req.requestId,
          details: { mfaToken },
        },
      });
      return;
    }
    sendSession(res, container, result);
  });

  router.post('/mfa/verify-login', authLimiter, async (req, res) => {
    const body = parse(mfaVerifyLoginBody, req.body);
    const { userId } = await container.tokens.verifyMfaToken(body.mfaToken);
    const result = await authTx(async (repos) => {
      await container.mfaService.verifySecondFactor(repos, userId, body.code);
      return container.authService.completeLogin(repos, userId, requestMeta(req));
    });
    sendSession(res, container, result);
  });

  /** Enrolment returns the otpauth URI once. There is no endpoint that reads the secret back. */
  router.post('/mfa/enroll', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    const user = await authTx((repos) => repos.users.findById(req.actor!.userId));
    if (!user) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Account not found', requestId: req.requestId } });
      return;
    }
    const result = await authTx((repos) => container.mfaService.enroll(repos, { id: user.id, email: user.email }));
    res.status(201).json(result);
  });

  router.post('/mfa/confirm', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    const body = parse(mfaCodeBody, req.body);
    const status = await authTx((repos) => container.mfaService.confirm(repos, req.actor!.userId, body.code));
    res.status(200).json(status);
  });

  router.get('/mfa', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    res.json(await authTx((repos) => container.mfaService.status(repos, req.actor!.userId)));
  });

  router.post('/mfa/disable', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    const body = parse(mfaCodeBody, req.body);
    await authTx((repos) => container.mfaService.disable(repos, req.actor!.userId, body.code));
    res.status(204).send();
  });

  /**
   * Interface preferences, per user rather than per tenant, so they follow the person across
   * workspaces and devices. Only the keys the client sends are merged.
   */
  router.get('/preferences', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    const user = await authTx((repos) => repos.users.findById(req.actor!.userId));
    if (!user) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Account not found', requestId: req.requestId } });
      return;
    }
    res.json({ preferences: user.preferences ?? {} });
  });

  router.patch('/preferences', authenticate(container.tokens, store), requireAuth, async (req, res) => {
    const body = parse(preferencesBody, req.body);
    const user = await authTx((repos) => repos.users.update(req.actor!.userId, { preferences: body }));
    res.json({ preferences: user.preferences ?? {} });
  });

  router.post('/refresh', authLimiter, async (req, res) => {
    const body = parse(refreshBody, req.body ?? {});
    const token = body.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'No refresh token', requestId: req.requestId } });
      return;
    }
    let result;
    try {
      result = await authTx((repos) => container.authService.refresh(repos, token, requestMeta(req)));
    } catch (error) {
      const details = DomainError.isDomainError(error) ? error.details : undefined;
      const familyId = typeof details?.revokeFamilyId === 'string' ? details.revokeFamilyId : null;
      const userId = typeof details?.userId === 'string' ? details.userId : null;
      if (familyId && userId) {
        await authTx((repos) =>
          container.authService.revokeCompromisedFamily(repos, familyId, userId, requestMeta(req)),
        );
      }
      throw error;
    }
    res.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(container));
    res.status(200).json({ accessToken: result.accessToken, expiresIn: result.accessTokenExpiresIn, user: result.user });
  });

  router.post('/logout', async (req, res) => {
    const token = (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? (req.body?.refreshToken as string | undefined);
    await authTx((repos) => container.authService.logout(repos, token, requestMeta(req)));
    res.clearCookie(REFRESH_COOKIE, { ...cookieOptions(container), maxAge: undefined });
    res.status(204).send();
  });

  router.post('/forgot-password', authLimiter, async (req, res) => {
    const body = parse(forgotPasswordBody, req.body);
    const result = await authTx((repos) =>
      container.authService.requestPasswordReset(repos, body.email, requestMeta(req)),
    );
    // Always 202: the response never reveals whether the address exists.
    res.status(202).json({
      status: 'accepted',
      ...(config.exposeDevTokens && result.token ? { devResetToken: result.token } : {}),
    });
  });

  router.post('/reset-password', authLimiter, async (req, res) => {
    const body = parse(resetPasswordBody, req.body);
    await authTx((repos) =>
      container.authService.resetPassword(repos, body.token, body.password, requestMeta(req)),
    );
    res.status(204).send();
  });

  return router;
}
