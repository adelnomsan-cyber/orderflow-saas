/**
 * Proves the demo seed runs against a database where row level security is enforced.
 *
 * A real PostgreSQL is started, the migrations are applied, the non-owner `orderflow_app` role
 * is created, and `prisma/seed.ts` is run as that role - the same command docs/deployment.md
 * tells an operator to run. Before the seed used the system context this failed on the first
 * membership insert with 42501.
 *
 *   npx tsx scripts/verify-seed.ts
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { Client } from 'pg';
import EmbeddedPostgres from 'embedded-postgres';

const PORT = 55445;
const DB = 'orderflow';
const OWNER_URL = `postgresql://orderflow:orderflow@localhost:${PORT}/${DB}`;
const APP_URL = `postgresql://orderflow_app:app_password@localhost:${PORT}/${DB}`;

async function main(): Promise<void> {
  const postgres = new EmbeddedPostgres({
    databaseDir: '/tmp/orderflow-seed-pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: PORT,
    persistent: false,
  });
  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase(DB);
  try {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: OWNER_URL }, stdio: 'pipe' });

    const admin = new Client({ connectionString: OWNER_URL });
    await admin.connect();
    await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orderflow_app') THEN
      CREATE ROLE orderflow_app LOGIN PASSWORD 'app_password' NOBYPASSRLS; END IF; END $$;`);
    await admin.query(`GRANT CONNECT ON DATABASE ${DB} TO orderflow_app`);
    await admin.query('GRANT USAGE ON SCHEMA public TO orderflow_app');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orderflow_app');
    await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orderflow_app');
    await admin.end();

    const seeded = spawnSync('npx', ['tsx', 'prisma/seed.ts'], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        STORE: 'postgres',
        DATABASE_URL: APP_URL,
        JWT_SECRET: 'seed-verification-secret-that-is-long-32',
        LOG_LEVEL: 'silent',
      },
      encoding: 'utf8',
    });
    if (seeded.status !== 0) {
      process.stderr.write(`${seeded.stdout ?? ''}${seeded.stderr ?? ''}\n`);
      throw new Error(`the seed failed as orderflow_app (exit ${seeded.status})`);
    }

    const check = new Client({ connectionString: OWNER_URL });
    await check.connect();
    const counts = await check.query(`SELECT
        (SELECT count(*)::int FROM tenants) AS tenants,
        (SELECT count(*)::int FROM users) AS users,
        (SELECT count(*)::int FROM memberships) AS memberships,
        (SELECT count(*)::int FROM products) AS products,
        (SELECT count(*)::int FROM orders) AS orders,
        (SELECT count(*)::int FROM users WHERE verified_at IS NULL) AS unverified`);
    await check.end();
    const row = counts.rows[0] as Record<string, number>;
    const expected = { tenants: 2, users: 2, memberships: 2, products: 5, orders: 2, unverified: 0 };
    for (const [key, value] of Object.entries(expected)) {
      if (row[key] !== value) throw new Error(`expected ${key}=${value}, got ${row[key]}`);
    }
    process.stdout.write(`seeded as orderflow_app: ${JSON.stringify(row)}\n`);
    process.stdout.write('SEED AS APPLICATION ROLE PASSED\n');
  } finally {
    await postgres.stop();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
