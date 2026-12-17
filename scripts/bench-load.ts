/**
 * Load baseline for the numbers in spec 11, run without k6 (no k6 binary is available on this
 * machine). Same shape as tests/load/order-flow.js: 50 concurrent virtual users, a browse mix of
 * product list, order list and dashboard, plus an occasional order write so the write path has a
 * measurement too. Records p50/p95/p99 per endpoint, throughput, error rate, CPU and RSS, and
 * then checks the invariants under load: no negative stock, no cross-tenant row, ledger adds up.
 *
 *   BENCH_WARMUP=45 BENCH_DURATION=300 npx tsx scripts/bench-load.ts
 *
 * The API runs in this process against a real PostgreSQL, connected as the non-owner
 * `orderflow_app` role, so row level security is evaluated on every query.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import { Client } from 'pg';
import EmbeddedPostgres from 'embedded-postgres';
import { createPrismaStore } from '@orderflow/db';
import { createApp } from '../apps/api/src/app';
import { createContainer } from '../apps/api/src/container';
import { loadConfig } from '../apps/api/src/config/env';
import { createLogger } from '../apps/api/src/core/logger';

const PG_PORT = 55441;
const API_PORT = 4400;
const DB = 'orderflow';
const OWNER_URL = `postgresql://orderflow:orderflow@localhost:${PG_PORT}/${DB}`;
const APP_URL = `postgresql://orderflow_app:app_password@localhost:${PG_PORT}/${DB}`;
const BASE = `http://127.0.0.1:${API_PORT}/api/v1`;
const WARMUP_MS = Number(process.env.BENCH_WARMUP ?? 45) * 1000;
const DURATION_MS = Number(process.env.BENCH_DURATION ?? 300) * 1000;
const VUS = Number(process.env.BENCH_VUS ?? 50);
const POOL_MAX = Number(process.env.BENCH_POOL ?? 10);
const PRODUCTS_PER_TENANT = 5_000;
const ORDERS_PER_TENANT = 25_000;

type Tag = 'list_products' | 'list_orders' | 'dashboard' | 'create_order';

const samples: Record<Tag, number[]> = { list_products: [], list_orders: [], dashboard: [], create_order: [] };
const failures: Record<Tag, number> = { list_products: 0, list_orders: 0, dashboard: 0, create_order: 0 };
const statuses: Record<string, number> = {};
let firstFailureBody = '';
let crossTenantLeaks = 0;
let stockConflicts = 0;

const pct = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};
const round = (n: number): number => Math.round(n * 10) / 10;

async function timed(tag: Tag, work: () => Promise<Response>): Promise<Response | null> {
  const started = performance.now();
  try {
    const response = await work();
    samples[tag].push(performance.now() - started);
    statuses[String(response.status)] = (statuses[String(response.status)] ?? 0) + 1;
    if (response.status >= 400 && !firstFailureBody) {
      firstFailureBody = `${tag} ${response.status} ${(await response.clone().text()).slice(0, 400)}`;
      process.stderr.write(`first failure: ${firstFailureBody}\n`);
    }
    if (response.status >= 400 && response.status !== 409) failures[tag] += 1;
    if (response.status === 409) stockConflicts += 1;
    return response;
  } catch {
    failures[tag] += 1;
    return null;
  }
}

let running: EmbeddedPostgres | null = null;

async function main(): Promise<void> {
  mkdirSync('/tmp/bench', { recursive: true });
  const postgres = new EmbeddedPostgres({
    databaseDir: '/tmp/bench/pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: PG_PORT,
    persistent: false,
  });
  running = postgres;
  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase(DB);
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: OWNER_URL }, stdio: 'pipe' });

  const admin = new Client({ connectionString: OWNER_URL });
  await admin.connect();
  await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orderflow_app') THEN
    CREATE ROLE orderflow_app LOGIN PASSWORD 'app_password' NOBYPASSRLS; END IF; END $$;`);
  await admin.query(`GRANT CONNECT ON DATABASE ${DB} TO orderflow_app`);
  await admin.query('GRANT USAGE ON SCHEMA public TO orderflow_app');
  await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orderflow_app');
  await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orderflow_app');

  const config = loadConfig({
    NODE_ENV: 'test',
    STORE: 'postgres',
    DATABASE_URL: APP_URL,
    JWT_SECRET: 'bench-secret-value-that-is-long-enough-32',
    EXPOSE_DEV_TOKENS: 'true',
    APP_ORIGIN: `http://127.0.0.1:${API_PORT}`,
    PORT: String(API_PORT),
    RATE_LIMIT_MAX: '100000',
    DATABASE_POOL_MAX: String(POOL_MAX),
    LOG_LEVEL: 'error',
  } as NodeJS.ProcessEnv);
  const store = createPrismaStore(APP_URL, { poolMax: POOL_MAX });
  const container = createContainer({ config, store, logger: createLogger('error') });
  const server = createServer(createApp(container));
  await new Promise<void>((resolve) => server.listen(API_PORT, '127.0.0.1', resolve));

  const post = async <T>(path: string, body: unknown, token?: string): Promise<T> => {
    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`POST ${path} -> ${response.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  };

  const makeOrg = async (name: string): Promise<{ tenantId: string; userId: string; token: string }> => {
    const email = `owner@${name.toLowerCase().replace(/[^a-z]+/g, '-')}.example`;
    const registered = await post<{ devVerificationToken?: string; tenants: { id: string }[]; user: { id: string } }>('/auth/register', {
      email,
      password: 'Str0ngPassword!23',
      displayName: name,
      organizationName: name,
    });
    if (registered.devVerificationToken) await post('/auth/verify-email', { token: registered.devVerificationToken });
    const loggedIn = await post<{ accessToken: string; tenants: { id: string }[] }>('/auth/login', { email, password: 'Str0ngPassword!23' });
    return { tenantId: loggedIn.tenants[0]!.id, userId: registered.user.id, token: loggedIn.accessToken };
  };

  const alpha = await makeOrg('Bench Alpha');
  const beta = await makeOrg('Bench Beta');

  const seedTenant = async (tenantId: string, userId: string): Promise<void> => {
    const warehouse = await admin.query('SELECT id FROM warehouses WHERE tenant_id = $1 ORDER BY is_default DESC LIMIT 1', [tenantId]);
    const warehouseId = warehouse.rows[0].id as string;
    await admin.query(
      `INSERT INTO products (id, tenant_id, sku, name, price_minor, active, created_at, updated_at)
       SELECT gen_random_uuid(), $1, 'SKU-' || g, 'Product ' || g, 1000 + (g % 900), true, now(), now()
       FROM generate_series(1, $2::int) g`,
      [tenantId, PRODUCTS_PER_TENANT],
    );
    await admin.query(
      `INSERT INTO inventory (tenant_id, warehouse_id, product_id, on_hand, reserved, updated_at)
       SELECT tenant_id, $2, id, 1000, 0, now() FROM products WHERE tenant_id = $1`,
      [tenantId, warehouseId],
    );
    await admin.query(
      `INSERT INTO customers (id, tenant_id, name, email, created_at, updated_at)
       SELECT gen_random_uuid(), $1, 'Customer ' || g, 'customer' || g || '@bench.example', now(), now()
       FROM generate_series(1, 500) g`,
      [tenantId],
    );
    await admin.query(
      `WITH cs AS (SELECT array_agg(id ORDER BY id) ids FROM customers WHERE tenant_id = $1)
       INSERT INTO orders (id, tenant_id, customer_id, warehouse_id, number, state, currency, total_minor,
                           version, placed_by_id, expires_at, created_at, updated_at)
       SELECT gen_random_uuid(), $1, cs.ids[1 + (g % array_length(cs.ids, 1))], $2, g, 'PAID', 'USD', 1000,
              0, $3, now() + interval '30 days', now() - (g || ' minutes')::interval, now()
       FROM generate_series(1, $4::int) g, cs`,
      [tenantId, warehouseId, userId, ORDERS_PER_TENANT],
    );
    await admin.query(
      `WITH ps AS (SELECT array_agg(id ORDER BY id) ids FROM products WHERE tenant_id = $1)
       INSERT INTO order_items (id, tenant_id, order_id, product_id, quantity, sku_snapshot, name_snapshot,
                                unit_price_minor, line_total_minor)
       SELECT gen_random_uuid(), $1, o.id, ps.ids[1 + (o.number % array_length(ps.ids, 1))], 1,
              'SKU-' || o.number, 'Product ' || o.number, 1000, 1000
       FROM orders o, ps WHERE o.tenant_id = $1`,
      [tenantId],
    );
  };

  const seedStarted = performance.now();
  await seedTenant(alpha.tenantId, alpha.userId);
  await seedTenant(beta.tenantId, beta.userId);
  const seedSeconds = round((performance.now() - seedStarted) / 1000);

  const ownProducts = await admin.query('SELECT id FROM products WHERE tenant_id = $1 ORDER BY id', [alpha.tenantId]);
  const ownCustomers = await admin.query('SELECT id FROM customers WHERE tenant_id = $1 ORDER BY id', [alpha.tenantId]);
  const ownProductIds = new Set(ownProducts.rows.map((row) => row.id as string));
  const productIds = [...ownProductIds];
  const customerIds = ownCustomers.rows.map((row) => row.id as string);
  const pick = <T,>(list: T[], seed: number): T => list[seed % list.length]!;

  const tenantList = await fetch(`${BASE}/tenants`, { headers: { authorization: `Bearer ${alpha.token}` } });
  const tenantListBody = (await tenantList.json()) as { items?: { id: string }[] };
  const tenantListOk = tenantList.status === 200 && (tenantListBody.items ?? []).some((item) => item.id === alpha.tenantId);

  const headers = { authorization: `Bearer ${alpha.token}`, 'content-type': 'application/json' };
  const tenantPath = `/tenants/${alpha.tenantId}`;

  const browse = async (worker: number, iteration: number): Promise<void> => {
    const products = await timed('list_products', () => fetch(`${BASE}${tenantPath}/products?limit=25`, { headers }));
    if (products && iteration % 20 === 0) {
      const body = (await products.json()) as { items?: { id: string }[] };
      for (const item of body.items ?? []) if (!ownProductIds.has(item.id)) crossTenantLeaks += 1;
    }
    await timed('list_orders', () => fetch(`${BASE}${tenantPath}/orders?limit=25`, { headers }));
    await timed('dashboard', () => fetch(`${BASE}${tenantPath}/reports/dashboard`, { headers }));
    if (iteration % 10 === 9) {
      const seed = worker * 7919 + iteration;
      await timed('create_order', () =>
        fetch(`${BASE}${tenantPath}/orders`, {
          method: 'POST',
          headers: { ...headers, 'idempotency-key': `bench-${worker}-${iteration}` },
          body: JSON.stringify({ customerId: pick(customerIds, seed), items: [{ productId: pick(productIds, seed), quantity: 1 }] }),
        }),
      );
    }
  };

  const until = (ms: number) => Date.now() + ms;
  const run = async (deadline: number, count: boolean): Promise<void> => {
    const worker = async (id: number): Promise<void> => {
      let iteration = 0;
      while (Date.now() < deadline) {
        if (count) await browse(id, iteration);
        else {
          await fetch(`${BASE}${tenantPath}/products?limit=25`, { headers });
          await fetch(`${BASE}${tenantPath}/reports/dashboard`, { headers });
        }
        iteration += 1;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    };
    await Promise.all(Array.from({ length: VUS }, (_, id) => worker(id)));
  };

  process.stdout.write(`seeded 2 tenants, ${PRODUCTS_PER_TENANT * 2} products, ${ORDERS_PER_TENANT * 2} orders in ${seedSeconds}s\n`);
  const warmupStarted = performance.now();
  await run(until(WARMUP_MS), false);
  const warmupSeconds = round((performance.now() - warmupStarted) / 1000);

  for (const tag of Object.keys(samples) as Tag[]) samples[tag] = [];
  const cpuBefore = process.cpuUsage();
  let peakRss = process.memoryUsage().rss;
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 500);
  const measuredStarted = performance.now();
  await run(until(DURATION_MS), true);
  const measuredSeconds = (performance.now() - measuredStarted) / 1000;
  clearInterval(sampler);
  const cpu = process.cpuUsage(cpuBefore);
  const cpuSeconds = (cpu.user + cpu.system) / 1_000_000;

  const connections = await admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1`, [DB]);
  const version = await admin.query('SHOW server_version');
  const negativeStock = await admin.query('SELECT count(*)::int AS n FROM inventory WHERE on_hand < 0 OR reserved < 0');
  const ledger = await admin.query(
    `SELECT count(*)::int AS n FROM (
       SELECT i.product_id, i.on_hand, 1000 + COALESCE(sum(m.on_hand_delta), 0) AS expected
       FROM inventory i LEFT JOIN stock_movements m ON m.tenant_id = i.tenant_id AND m.product_id = i.product_id
       WHERE i.tenant_id = $1 GROUP BY i.product_id, i.on_hand
     ) t WHERE on_hand <> expected`,
    [alpha.tenantId],
  );
  const crossTenantRows = await admin.query(
    `SELECT (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.tenant_id <> o.tenant_id) AS items,
            (SELECT count(*)::int FROM orders WHERE tenant_id NOT IN ($1, $2)) AS orders`,
    [alpha.tenantId, beta.tenantId],
  );
  const writeCount = samples.create_order.length;

  const report = {
    tool: 'scripts/bench-load.ts (Node fetch harness; k6 is not installed on this machine)',
    startedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      totalMemGb: round(os.totalmem() / 1024 ** 3),
      postgres: version.rows[0].server_version as string,
      apiRole: 'orderflow_app (NOBYPASSRLS, row level security evaluated on every query)',
      dbPoolMax: POOL_MAX,
      store: 'postgres (Prisma)',
      connections: connections.rows[0].n as number,
    },
    dataset: { tenants: 2, products: PRODUCTS_PER_TENANT * 2, orders: ORDERS_PER_TENANT * 2, seedSeconds },
    profile: { vus: VUS, warmupSeconds, measuredSeconds: round(measuredSeconds), thinkTimeMs: 1000 },
    latencyMs: Object.fromEntries(
      (Object.keys(samples) as Tag[]).map((tag) => [
        tag,
        {
          count: samples[tag].length,
          p50: round(pct(samples[tag], 50)),
          p95: round(pct(samples[tag], 95)),
          p99: round(pct(samples[tag], 99)),
          max: round(Math.max(0, ...samples[tag])),
          failures: failures[tag],
        },
      ]),
    ),
    throughput: {
      requests: Object.values(samples).reduce((sum, list) => sum + list.length, 0),
      rps: round(Object.values(samples).reduce((sum, list) => sum + list.length, 0) / measuredSeconds),
      orderWrites: writeCount,
      orderWritesPerMinute: round((writeCount / measuredSeconds) * 60),
      unexpectedErrors: Object.values(failures).reduce((sum, n) => sum + n, 0),
      errorRate: round((Object.values(failures).reduce((sum, n) => sum + n, 0) / Math.max(1, Object.values(samples).reduce((sum, list) => sum + list.length, 0))) * 10000) / 100,
      stockConflicts,
    },
    resources: {
      apiCpuSeconds: round(cpuSeconds),
      apiCpuCores: round(cpuSeconds / measuredSeconds),
      peakRssMb: round(peakRss / 1024 ** 2),
      dbConnections: connections.rows[0].n as number,
    },
    statuses,
    tenantListOk,
    invariants: {
      negativeStock: negativeStock.rows[0].n as number,
      ledgerMismatches: ledger.rows[0].n as number,
      crossTenantItems: crossTenantRows.rows[0].items as number,
      foreignTenantOrders: crossTenantRows.rows[0].orders as number,
      crossTenantLeaksInResponses: crossTenantLeaks,
    },
  };
  writeFileSync('/tmp/bench/results.json', `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  await store.close();
  await admin.end();
  await postgres.stop();
}

main().catch(async (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  // Do not leave a postmaster behind holding the port: the next run would fail to bind.
  await running?.stop().catch(() => undefined);
  process.exit(1);
});
