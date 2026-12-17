import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma 7 moves the connection URL out of schema.prisma.
 *
 * `prisma generate` never opens a connection, but it still validates this config, so a fresh
 * clone with no .env (or a shell that has not exported DATABASE_URL) must not fail. The
 * fallback is the compose default; anything that actually connects - migrate, studio, the app -
 * uses whatever DATABASE_URL it is given and fails loudly if that is wrong.
 *
 * `migrate diff --from-migrations` and `migrate dev` also need a shadow database: a scratch
 * database Prisma creates and drops to replay the migration history. It must be a different
 * database on the same server. Set PRISMA_SHADOW_DATABASE_URL to override, otherwise the
 * name is derived from DATABASE_URL by suffixing `_shadow`.
 */
const FALLBACK_DATABASE_URL = 'postgresql://orderflow:orderflow@localhost:5432/orderflow';

const databaseUrl = process.env.DATABASE_URL ?? FALLBACK_DATABASE_URL;

const shadowUrlFrom = (url: string): string => {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.replace(/^\//, '') || 'orderflow';
    parsed.pathname = `/${name}_shadow`;
    return parsed.toString();
  } catch {
    return FALLBACK_DATABASE_URL.replace(/\/orderflow$/, '/orderflow_shadow');
  }
};

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // env('DATABASE_URL') is deliberately not used: it throws when the variable is absent,
    // which would break generate on a machine that has not configured a database yet.
    url: databaseUrl,
    shadowDatabaseUrl: process.env.PRISMA_SHADOW_DATABASE_URL ?? shadowUrlFrom(databaseUrl),
  },
});
