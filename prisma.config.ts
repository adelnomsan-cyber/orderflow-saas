import { defineConfig, env } from 'prisma/config';

/**
 * Prisma 7 moves the connection URL out of schema.prisma. Migrate and studio read it
 * from here; the application builds its own client with the pg driver adapter
 * (packages/db/src/prisma.ts), so runtime and CLI share one URL.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
