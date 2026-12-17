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
    // Analytics runs four aggregate queries that only exist in the Prisma adapter, so this is the
    // check that turns "the in-memory store agrees with itself" into "PostgreSQL returns the same
    // numbers": captured 2500 less a 1000 refund, one paid order, one product, nothing left on the
    // shelf, and no previous period to compare against.
    const analytics = await request(app).get(`/api/v1/tenants/${tenantId}/reports/analytics`).set(auth).expect(200);
    assert(
      analytics.body.revenue.capturedMinor === '2500' &&
        analytics.body.revenue.refundedMinor === '1000' &&
        analytics.body.revenue.netMinor === sales.body.netMinor,
      `analytics revenue matches the sales report (${analytics.body.revenue.netMinor} vs ${sales.body.netMinor})`,
    );
    assert(analytics.body.revenue.refundRatePct === 40, `refund rate is 40% of captured (got ${analytics.body.revenue.refundRatePct})`);
    assert(
      analytics.body.revenue.ordersPaid === 1 && analytics.body.revenue.averageOrderMinor === '2500',
      `one paid order, average order 2500 (got ${analytics.body.revenue.ordersPaid}/${analytics.body.revenue.averageOrderMinor})`,
    );
    assert(
      analytics.body.topProducts.length === 1 &&
        analytics.body.topProducts[0].sku === 'PG-1' &&
        analytics.body.topProducts[0].unitsSold === 1,
      'top products lists the one widget sold',
    );
    assert(
      analytics.body.customers.customers === 1 && analytics.body.customers.repeat === 0,
      'one customer, no repeat purchase',
    );
    assert(
      analytics.body.stock.units === 0 && analytics.body.stock.valueMinor === '0' && analytics.body.stock.lowStockCount === 1,
      `stock value is empty and flagged low (${JSON.stringify(analytics.body.stock)})`,
    );
    const dailyTotal = analytics.body.daily.reduce((sum: bigint, day: { amountMinor: string }) => sum + BigInt(day.amountMinor), 0n);
    assert(
      analytics.body.daily.length === 31 && dailyTotal === 1500n,
      `dense daily series sums to the net (${analytics.body.daily.length} days, ${dailyTotal})`,
    );
    assert(analytics.body.revenue.netChangePct === null, 'no previous period means no percentage');

    const audit = await request(app).get(`/api/v1/tenants/${tenantId}/audit-logs?limit=50`).set(auth).expect(200);
    assert(audit.body.items.length >= 6, `audit trail has ${audit.body.items.length} entries`);

    log('discounts on real PostgreSQL');
    const code = await request(app)
      .post(`/api/v1/tenants/${tenantId}/discounts`)
      .set(auth)
      .send({ code: 'PG-TEN', kind: 'PERCENTAGE', percent: 10, usageLimit: 1 })
      .expect(201);
    assert(code.body.percentBp === 1000, `10% is stored as 1000 basis points (got ${code.body.percentBp})`);
    const duplicate = await request(app)
      .post(`/api/v1/tenants/${tenantId}/discounts`)
      .set(auth)
      .send({ code: 'pg-ten', kind: 'PERCENTAGE', percent: 20 });
    assert(duplicate.status === 409, 'a duplicate code is refused case-insensitively');

    // The earlier journey sold the last unit, so restock before ordering against the code.
    await request(app)
      .post(`/api/v1/tenants/${tenantId}/inventory/adjustments`)
      .set(auth)
      .send({ productId: product.body.id, warehouseId, onHandDelta: 10, reason: 'restock for discounts' })
      .expect(201);

    const discounted = await request(app)
      .post(`/api/v1/tenants/${tenantId}/orders`)
      .set(auth)
      .send({
        customerId: customer.body.id,
        items: [{ productId: product.body.id, quantity: 4 }],
        discountCode: 'pg-ten',
      })
      .expect(201);
    assert(
      discounted.body.subtotalMinor === '10000' && discounted.body.discountMinor === '1000' && discounted.body.totalMinor === '9000',
      `the order is repriced by the code (${discounted.body.subtotalMinor}/${discounted.body.discountMinor}/${discounted.body.totalMinor})`,
    );
    const discountedPayment = await request(app)
      .post(`/api/v1/tenants/${tenantId}/orders/${discounted.body.id}/payments`)
      .set(auth)
      .send({ outcome: 'SUCCESS' })
      .expect(201);
    assert(discountedPayment.body.amountMinor === '9000', 'the capture follows the discounted total');

    const exhausted = await request(app)
      .post(`/api/v1/tenants/${tenantId}/orders`)
      .set(auth)
      .send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }], discountCode: 'PG-TEN' });
    assert(
      exhausted.status === 409 && exhausted.body.error.code === 'DISCOUNT_EXHAUSTED',
      `the single permitted use is enforced (got ${exhausted.status}/${exhausted.body.error?.code})`,
    );

    const discountList = await request(app).get(`/api/v1/tenants/${tenantId}/discounts`).set(auth).expect(200);
    assert(
      discountList.body.items.length === 1 && discountList.body.items[0].usage === 1,
      `the management list counts the live redemption (got ${JSON.stringify(discountList.body.items.map((d: { usage: number }) => d.usage))})`,
    );

    const discountedReport = await request(app).get(`/api/v1/tenants/${tenantId}/reports/sales`).set(auth).expect(200);
    assert(
      discountedReport.body.capturedMinor === '11500' && discountedReport.body.discountMinor === '1000',
      `the sales report carries the discount (captured ${discountedReport.body.capturedMinor}, discount ${discountedReport.body.discountMinor})`,
    );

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
