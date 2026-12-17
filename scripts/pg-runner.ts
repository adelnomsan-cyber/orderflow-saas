import { existsSync } from 'node:fs';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

/**
 * The demo's PostgreSQL. `DEMO_PGDATA` decides where the data directory lives; it defaults to the
 * old /tmp path so the location does not change for anyone.
 *
 * The cluster is now persistent: stopping it leaves the data directory alone, and a directory that
 * already holds a cluster is started rather than re-created. That is what keeps orders across a
 * restart, and it is also why the default /tmp path now resumes a previous run instead of wiping
 * it: delete the directory to get a clean demo.
 */
const dataDir = process.env.DEMO_PGDATA ?? '/tmp/demo-pgdata';

async function main(): Promise<void> {
  const alreadyInitialised = existsSync(join(dataDir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'orderflow',
    password: 'orderflow',
    port: 55450,
    persistent: true,
  });
  // initdb refuses a non-empty directory, and an existing cluster does not need it.
  if (!alreadyInitialised) await pg.initialise();
  await pg.start();
  const client = pg.getPgClient();
  await client.connect();
  const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = 'orderflow'");
  await client.end();
  if (existing.rowCount === 0) await pg.createDatabase('orderflow');
  process.stdout.write(`PG READY 55450 (data directory ${dataDir}, ${alreadyInitialised ? 'reused' : 'created'})\n`);
  const stop = async () => {
    await pg.stop().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  setInterval(() => undefined, 1000);
}
main().catch((error) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});
