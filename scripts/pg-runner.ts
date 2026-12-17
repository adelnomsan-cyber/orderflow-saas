import EmbeddedPostgres from 'embedded-postgres';

async function main(): Promise<void> {
  const pg = new EmbeddedPostgres({
    databaseDir: '/tmp/demo-pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: 55450,
    persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('orderflow');
  process.stdout.write('PG READY 55450\n');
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
