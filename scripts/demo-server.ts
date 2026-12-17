/**
 * The single-process demo server: what the hosted demo image runs.
 *
 * Render's free tier gives one web service and no Redis, so this entrypoint does the work the
 * compose stack splits across four containers:
 *
 *   1. applies the migrations (idempotent: `prisma migrate deploy` is a no-op once applied)
 *   2. seeds the demo workspace if it is not there yet, so a cold start is never an empty app
 *   3. starts the outbox relay, the notification consumer and the reservation expiry scanner
 *      on an interval inside this process, replacing the worker container
 *   4. serves the API and the built web client from one origin on $PORT, bound to 0.0.0.0
 *
 * Everything it needs comes from the environment: DATABASE_URL, PORT, JWT_SECRET, and optionally
 * DEMO_INLINE_WORKER=off to disable the background loop.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createPrismaStore } from '@orderflow/db';
import { createApp } from '../apps/api/src/app';
import { createContainer } from '../apps/api/src/container';
import { loadConfig } from '../apps/api/src/config/env';
import { createLogger } from '../apps/api/src/core/logger';
import { LogMailer } from '../apps/api/src/core/mailer';
import { OutboxRelay } from '../apps/worker/src/outbox/relay';
import { InMemoryQueue } from '../apps/worker/src/providers/queue';
import { NotificationConsumer } from '../apps/worker/src/consumers/notifications';
import { expireDueReservations } from '../apps/worker/src/reservations/expiry';
import { seedDemo } from '../prisma/demo-seed';

const say = (message: string): void => {
  process.stdout.write(`${new Date().toISOString()} ${message}\n`);
};

/**
 * The signing secret, from `JWT_SECRET` when it is set (unchanged behaviour) and otherwise from a
 * file, created on first boot.
 *
 * The file exists because a new secret on every boot signs everybody out: sessions are signed with
 * it, so a demo that regenerates the secret on each restart cannot stay logged in. `DEMO_JWT_SECRET_FILE`
 * moves it somewhere that survives a restart; it defaults to the old /tmp location.
 */
const resolveJwtSecret = (): void => {
  if (process.env.JWT_SECRET) return;
  const path = process.env.DEMO_JWT_SECRET_FILE ?? '/tmp/orderflow-demo-jwt-secret';
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (existing.length >= 32) {
      process.env.JWT_SECRET = existing;
      return;
    }
  } catch {
    // No file yet: fall through and create one.
  }
  const secret = randomBytes(32).toString('hex');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${secret}\n`, { mode: 0o600 });
  process.env.JWT_SECRET = secret;
  say(`generated a JWT secret at ${path}`);
};

async function main(): Promise<void> {
  const startedAt = Date.now();
  resolveJwtSecret();
  const config = loadConfig({ ...process.env, STORE: 'postgres' } as NodeJS.ProcessEnv);
  if (!config.DATABASE_URL) throw new Error('DATABASE_URL is required for the demo server');
  const logger = createLogger(config.LOG_LEVEL);

  // 1. Schema. `migrate deploy` applies only what is missing, so a restart is a no-op.
  say('applying migrations');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: config.DATABASE_URL },
    stdio: 'inherit',
  });

  const store = createPrismaStore(config.DATABASE_URL, { poolMax: config.DATABASE_POOL_MAX });
  const container = createContainer({ config, store, logger });

  // 2. Demo data, only when it is missing.
  const seeded = await seedDemo(store, say);
  say(`demo data: ${seeded.created ? 'created' : 'already present'}`);

  // 3. The worker's job, inline. One loop, no Redis, no second process.
  let timer: NodeJS.Timeout | null = null;
  if (process.env.DEMO_INLINE_WORKER !== 'off') {
    const publisher = new InMemoryQueue();
    const relay = new OutboxRelay(store, publisher, { batchSize: 25, maxAttempts: 5 }, logger);
    const consumer = new NotificationConsumer(store, new LogMailer(logger), logger);
    const tick = async (): Promise<void> => {
      try {
        const result = await relay.drainOnce();
        for (const message of publisher.messages.splice(0)) await consumer.handle(message);
        await expireDueReservations(store, logger, { limit: 25 });
        if (result.dispatched > 0) say(`outbox: dispatched ${result.dispatched}`);
      } catch (error) {
        logger.error({ err: error }, 'inline worker tick failed');
      }
    };
    timer = setInterval(() => void tick(), Number(process.env.DEMO_WORKER_INTERVAL_MS ?? 5000));
    void tick();
    say('inline worker running (outbox relay, notifications, reservation expiry)');
  }

  // 4. One origin: the API, and the built client with a SPA fallback when it is present.
  const webDist = resolve(process.env.WEB_DIST ?? join(__dirname, '..', 'apps', 'web', 'dist'));
  const app = createApp(container, { webDir: webDist });
  say(existsSync(webDist) ? `serving the web client from ${webDist}` : `no web build at ${webDist}; serving the API only`);

  const port = Number(process.env.PORT ?? config.PORT);
  const server = createServer(app);
  await new Promise<void>((resolveListen) => server.listen(port, '0.0.0.0', resolveListen));
  say(`orderflow demo listening on 0.0.0.0:${port} after ${Math.round((Date.now() - startedAt) / 1000)}s`);

  const shutdown = (signal: string): void => {
    say(`${signal} received, shutting down`);
    if (timer) clearInterval(timer);
    server.close(() => {
      void store.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
