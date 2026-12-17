import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { DomainError } from '@orderflow/domain';
import { errorHandler, notFoundHandler } from './core/errors';
import { requestContext } from './middleware/request-context';
import { createRateLimiters } from './middleware/rate-limit';
import { authRouter } from './http/auth-router';
import { tenantRouter } from './http/tenant-router';
import type { Container } from './container';

/**
 * Express application (spec 03/08/09). The raw-body webhook route is mounted before the
 * JSON parser so the signature is verified over the exact bytes the provider sent.
 */
export interface AppOptions {
  /**
   * Directory of a built web client to serve from the same origin, with a SPA fallback. The
   * hosted demo image passes it; the compose stack leaves it out because nginx serves the client.
   */
  readonly webDir?: string;
}

export function createApp(container: Container, options: AppOptions = {}): Express {
  const app = express();
  const { config, logger, store } = container;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestContext);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
    }),
  );
  app.use(
    cors({
      origin: [config.APP_ORIGIN],
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'],
      exposedHeaders: ['x-request-id', 'ratelimit-limit', 'ratelimit-remaining'],
    }),
  );

  const limiters = createRateLimiters({
    windowSeconds: config.RATE_LIMIT_WINDOW_SECONDS,
    generalMax: config.RATE_LIMIT_MAX,
    authMax: config.AUTH_RATE_LIMIT_MAX,
  });

  // Signed webhook: raw body, no JWT, before any JSON parsing.
  app.post(
    '/api/v1/webhooks/payments/:provider',
    express.raw({ type: 'application/json', limit: '64kb' }),
    async (req, res) => {
      const providerName = Array.isArray(req.params.provider) ? req.params.provider[0] : req.params.provider;
      if (providerName !== container.payments.name) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Unknown payment provider', requestId: req.requestId },
        });
        return;
      }
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
      // A webhook arrives with no session and no tenant: it is resolved from the provider
      // reference inside the transaction, so this one path runs with the system RLS context.
      // Paymob puts its signature in the query string (`?hmac=...`), Stripe in a header. Both
      // reach the adapter through the same argument; the adapter decides which one it expects.
      const signatureHeaders: Record<string, string | string[] | undefined> = { ...req.headers };
      if (typeof req.query.hmac === 'string') signatureHeaders.hmac = req.query.hmac;
      const result = await store.transaction(
        (repos) => container.paymentService.handleWebhook(repos, raw, signatureHeaders, req.requestId ?? 'unknown'),
        { system: true },
      );
      res.status(200).json({ received: true, duplicate: result.duplicate });
    },
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  /**
   * The one health endpoint a hosting platform should point at: healthy only when the database
   * answers a read, so a platform restart loop starts when the database is gone, not before.
   */
  app.get('/healthz', async (_req, res) => {
    try {
      await store.transaction((repos) => repos.tenants.findBySlug('__readiness__'), { system: true });
      res.json({ status: 'ok', store: config.STORE });
    } catch (error) {
      logger.error({ err: error }, 'healthz failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/health/ready', async (_req, res) => {
    try {
      // Cheap dependency check: the store must answer a read.
      await store.repos.tenants.findBySlug('__readiness__');
      res.json({ status: 'ready', store: config.STORE });
    } catch (error) {
      logger.error({ err: error }, 'readiness check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/api/v1/auth', authRouter(container, limiters.auth));
  app.use('/api/v1/tenants', tenantRouter(container, limiters.general));

  // Mounted before the 404 handler, so a deep link like /orders returns the SPA shell rather
  // than a JSON 404. API and health paths are excluded from the fallback.
  if (options.webDir && existsSync(options.webDir)) {
    app.use(express.static(options.webDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/healthz|\/health\/).*/, (_req, res) => {
      res.sendFile(join(options.webDir as string, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  app.locals.container = container;
  return app;
}

export { DomainError };
