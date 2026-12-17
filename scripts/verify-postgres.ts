/**
 * Live-database verification for the PostgreSQL adapter.
 *
 * Starts a real PostgreSQL server (embedded, no root needed), applies the migrations, then
 * drives the API through the same journey the integration suite covers and asserts the
 * outcomes. This is the script that turns "the adapter typechecks" into "the adapter works".
 *
 *   npx tsx scripts/verify-postgres.ts
 */
import { execFileSync } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import request from 'supertest';
import { createApp } from '../apps/api/src/app';
import { createContainer } from '../apps/api/src/container';
import { loadConfig } from '../apps/api/src/config/env';
import { createLogger } from '../apps/api/src/core/logger';
import { createPrismaStore } from '@orderflow/db';
import { seed } from '../prisma/seed';

const PORT = 55432;
const URL = `postgresql://orderflow:orderflow@localhost:${PORT}/orderflow`;

const log = (message: string) => process.stdout.write(`${message}\n`);
const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  log(`  ok  ${message}`);
};

async function main(): Promise<void> {
  const pg = new EmbeddedPostgres({
    databaseDir: '/tmp/orderflow-pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: PORT,
    persistent: false,
  });
  log('starting embedded postgres...');
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('orderflow');

  try {
    log('applying migrations...');
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: URL },
      stdio: 'pipe',
    });

    log('seeding demo data...');
    const seeded = await seed(createPrismaStore(URL));
    assert(seeded.tenants.length === 2 && seeded.products === 5 && seeded.orders === 2, `seed produced 2 tenants, 5 products, 2 orders (got ${seeded.tenants.length}/${seeded.products}/${seeded.orders})`);

    const config = loadConfig({
      NODE_ENV: 'test',
      STORE: 'postgres',
      DATABASE_URL: URL,
      JWT_SECRET: 'verify-secret-value-that-is-long-enough-32',
      EXPOSE_DEV_TOKENS: 'true',
      LOG_LEVEL: 'info',
      AUTH_RATE_LIMIT_MAX: '1000',
      RATE_LIMIT_MAX: '10000',
      PAYMENT_WEBHOOK_SECRET: 'whsec_verify_secret',
      PAYMENT_ACCOUNT: 'acct_verify',
    } as NodeJS.ProcessEnv);
    const store = createPrismaStore(URL);
    const container = createContainer({ config, store, logger: createLogger('info') });
    const app = createApp(container);

    log('auth + tenant');
    const password = 'Str0ngPassword!23';
    const register = await request(app).post('/api/v1/auth/register').send({ email: 'pg@verify.example', password, displayName: 'PG' });
    assert(register.status === 201, 'register 201');
    await request(app).post('/api/v1/auth/verify-email').send({ token: register.body.devVerificationToken }).expect(204);
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'pg@verify.example', password });
    assert(login.status === 200, 'login 200 after verification');
    const token = login.body.accessToken as string;
    const auth = { authorization: `Bearer ${token}` };
    const tenant = await request(app).post('/api/v1/tenants').set(auth).send({ name: 'PG Workspace', currency: 'USD' });
    assert(tenant.status === 201, 'tenant created');
    const tenantId = tenant.body.id as string;
    const warehouses = await request(app).get(`/api/v1/tenants/${tenantId}/warehouses`).set(auth).expect(200);
    const warehouseId = warehouses.body.items[0].id as string;

    log('catalog + stock');
    const product = await request(app)
      .post(`/api/v1/tenants/${tenantId}/products`)
      .set(auth)
      .send({ sku: 'PG-1', name: 'Widget', priceMinor: '2500' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tenants/${tenantId}/inventory/adjustments`)
      .set(auth)
      .send({ productId: product.body.id, warehouseId, onHandDelta: 1, reason: 'initial stock' })
      .expect(201);
    const customer = await request(app)
      .post(`/api/v1/tenants/${tenantId}/customers`)
      .set(auth)
      .send({ name: 'PG Buyer' })
      .expect(201);

    log('last-unit race against real row locks');
    const [a, b] = await Promise.all([
      request(app).post(`/api/v1/tenants/${tenantId}/orders`).set(auth).send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] }),
      request(app).post(`/api/v1/tenants/${tenantId}/orders`).set(auth).send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] }),
    ]);
    const statuses = [a.status, b.status].sort();
    if (statuses[1] >= 500) log(`  debug  bodies: ${JSON.stringify([a.body, b.body])}`);
    assert(statuses[0] === 201 && statuses[1] === 409, `exactly one order wins the last unit (got ${statuses.join(',')})`);
    const winner = a.status === 201 ? a : b;

    log('payment, shipment, delivery');
    const payment = await request(app)
      .post(`/api/v1/tenants/${tenantId}/orders/${winner.body.id}/payments`)
      .set(auth)
      .send({ outcome: 'SUCCESS' })
      .expect(201);
    assert(payment.body.status === 'CAPTURED', 'payment captured');
    await request(app).post(`/api/v1/tenants/${tenantId}/orders/${winner.body.id}/process`).set(auth).send({}).expect(200);
    await request(app).post(`/api/v1/tenants/${tenantId}/orders/${winner.body.id}/ship`).set(auth).send({}).expect(200);
    const delivered = await request(app)
      .post(`/api/v1/tenants/${tenantId}/orders/${winner.body.id}/deliver`)
      .set(auth)
      .send({})
      .expect(200);
    assert(delivered.body.state === 'DELIVERED', 'order delivered');

    const stock = await request(app).get(`/api/v1/tenants/${tenantId}/inventory?productId=${product.body.id}`).set(auth).expect(200);
    assert(stock.body.items[0].onHand === 0 && stock.body.items[0].reserved === 0, 'stock consumed exactly once');

    log('refund ceiling');
    const refund = await request(app)
      .post(`/api/v1/tenants/${tenantId}/payments/${payment.body.id}/refunds`)
      .set(auth)
      .send({ amountMinor: '1000' })
      .expect(201);
    assert(refund.body.status === 'SUCCEEDED', 'partial refund recorded');
    const over = await request(app)
      .post(`/api/v1/tenants/${tenantId}/payments/${payment.body.id}/refunds`)
      .set(auth)
      .send({ amountMinor: '9999' });
    assert(over.status === 409 && over.body.error.code === 'REFUND_EXCEEDS_CAPTURED', 'refund ceiling enforced');

    log('report + audit');
    const sales = await request(app).get(`/api/v1/tenants/${tenantId}/reports/sales`).set(auth).expect(200);
    assert(sales.body.capturedMinor === '2500' && sales.body.netMinor === '1500', 'sales report nets the refund');
    const audit = await request(app).get(`/api/v1/tenants/${tenantId}/audit-logs?limit=50`).set(auth).expect(200);
    assert(audit.body.items.length >= 6, `audit trail has ${audit.body.items.length} entries`);

    log('tenant isolation');
    const other = await request(app).post('/api/v1/auth/register').send({ email: 'other@verify.example', password, displayName: 'Other' });
    await request(app).post('/api/v1/auth/verify-email').send({ token: other.body.devVerificationToken }).expect(204);
    const otherLogin = await request(app).post('/api/v1/auth/login').send({ email: 'other@verify.example', password }).expect(200);
    const otherToken = otherLogin.body.accessToken as string;
    const cross = await request(app)
      .get(`/api/v1/tenants/${tenantId}/products/${product.body.id}`)
      .set('authorization', `Bearer ${otherToken}`);
    assert(cross.status === 404, 'a foreign tenant gets 404, not the object');

    await store.close();
    log('\nPOSTGRES VERIFICATION PASSED');
  } finally {
    await pg.stop();
  }
}

main().catch((error) => {
  process.stderr.write(`\nPOSTGRES VERIFICATION FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  if (error instanceof Error && error.stack) process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
