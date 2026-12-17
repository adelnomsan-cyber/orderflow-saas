import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma 7 moves the connection URL out of schema.prisma.
 *
 * `prisma generate` never opens a connection, but it still validates this config, so a fresh
 * clone with no .env (or a shell that has not exported DATABASE_URL) must not fail. The
 * fallback is the compose default; anything that actually connects - migrate, studio, the app -
 * uses whatever DATABASE_URL it is given and fails loudly if that is wrong.
 */
const FALLBACK_DATABASE_URL = 'postgresql://orderflow:orderflow@localhost:5432/orderflow';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // env('DATABASE_URL') is deliberately not used: it throws when the variable is absent,
    // which would break generate on a machine that has not configured a database yet.
    url: process.env.DATABASE_URL ?? FALLBACK_DATABASE_URL,
  },
});
