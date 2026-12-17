/**
 * Local demo server: seeds the in-memory store with the demo tenants, then serves the API.
 * Used by the screenshot script and handy for a quick look at the app without PostgreSQL.
 *
 *   npx tsx scripts/dev-server.ts
 */
import { createMemoryStore } from '@orderflow/db';
import { createApp } from '../apps/api/src/app';
import { createContainer } from '../apps/api/src/container';
import { loadConfig } from '../apps/api/src/config/env';
import { createLogger } from '../apps/api/src/core/logger';
import { seed } from '../prisma/seed';

async function main(): Promise<void> {
  const config = loadConfig({
    NODE_ENV: 'development',
    STORE: 'memory',
    EXPOSE_DEV_TOKENS: 'true',
    PORT: process.env.PORT ?? '3000',
    LOG_LEVEL: 'warn',
  } as NodeJS.ProcessEnv);
  const store = createMemoryStore();
  const summary = await seed(store);
  const container = createContainer({ config, store, logger: createLogger('warn') });
  createApp(container).listen(config.PORT, () => {
    process.stdout.write(`demo api on :${config.PORT} with ${summary.tenants.length} tenants\n`);
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
