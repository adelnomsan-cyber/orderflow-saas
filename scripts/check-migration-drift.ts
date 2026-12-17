/**
 * Migration drift check against a real server, the same command CI runs:
 *
 *   prisma migrate deploy            apply the history to a clean database
 *   prisma migrate diff --exit-code  prove the schema matches the migrations
 *
 * The diff needs a shadow database, so this starts an embedded PostgreSQL, creates both
 * databases and points PRISMA_SHADOW_DATABASE_URL at the second one.
 */
import { execFileSync } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';

const PORT = 55433;
const BASE = `postgresql://orderflow:orderflow@localhost:${PORT}`;

const run = (args: string[], env: NodeJS.ProcessEnv = {}): string =>
  execFileSync('npx', args, { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function main(): Promise<void> {
  const pg = new EmbeddedPostgres({
    databaseDir: '/tmp/orderflow-drift-pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: PORT,
    persistent: false,
  });
  process.stdout.write('starting embedded postgres...\n');
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('orderflow');
  await pg.createDatabase('orderflow_shadow');

  const env = { DATABASE_URL: `${BASE}/orderflow`, PRISMA_SHADOW_DATABASE_URL: `${BASE}/orderflow_shadow` };
  try {
    process.stdout.write('applying migrations...\n');
    run(['prisma', 'migrate', 'deploy'], env);

    process.stdout.write('checking for drift...\n');
    const output = run(
      ['prisma', 'migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema', 'prisma/schema.prisma', '--exit-code'],
      env,
    );
    process.stdout.write(output || 'no drift\n');
    process.stdout.write('MIGRATION DRIFT CHECK PASSED\n');
  } finally {
    await pg.stop();
  }
}

main().catch((error) => {
  process.stderr.write(`MIGRATION DRIFT CHECK FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
