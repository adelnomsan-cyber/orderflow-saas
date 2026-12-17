import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaStore } from '@orderflow/db';
import { createContainer } from '../../apps/api/src/container';
import { createLogger } from '../../apps/api/src/core/logger';
import { loadConfig } from '../../apps/api/src/config/env';

/**
 * Row level security, proved at the database rather than in the service layer.
 *
 * A real PostgreSQL is started, the migrations are applied, and a second, non-owner role
 * (`orderflow_app`, no BYPASSRLS) connects. Every assertion below runs as that role, with the
 * application code nowhere in the path: if a policy were missing or wrong, these reads and
 * writes would succeed and the test would fail.
 */
const PORT = 55434;
const OWNER_URL = `postgresql://orderflow:orderflow@localhost:${PORT}/orderflow`;
const APP_URL = `postgresql://orderflow_app:app_password@localhost:${PORT}/orderflow`;

const TENANT_TABLES = [
  'memberships', 'invitations', 'categories', 'products', 'warehouses', 'inventory',
  'stock_movements', 'stock_reservations', 'customers', 'orders', 'order_items', 'payments',
  'refunds', 'shipments', 'idempotency_keys', 'outbox_events', 'notifications', 'audit_logs',
];

let postgres: EmbeddedPostgres | null = null;
let tenantA = '';
let tenantB = '';
let productB = '';
let orderB = '';

beforeAll(async () => {
  postgres = new EmbeddedPostgres({
    databaseDir: '/tmp/orderflow-rls-pgdata',
    user: 'orderflow',
    password: 'orderflow',
    port: PORT,
    persistent: false,
  });
  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase('orderflow');

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: OWNER_URL },
    stdio: 'pipe',
  });

  // Seed two tenants through the real services, as the owner role (which bypasses RLS).
  const config = loadConfig({
    NODE_ENV: 'test',
    STORE: 'postgres',
    DATABASE_URL: OWNER_URL,
    JWT_SECRET: 'rls-secret-value-that-is-long-enough-32',
    EXPOSE_DEV_TOKENS: 'true',
    LOG_LEVEL: 'silent',
  } as NodeJS.ProcessEnv);
  const store = createPrismaStore(OWNER_URL);
  const container = createContainer({ config, store, logger: createLogger('silent') });

  const makeTenant = async (email: string, name: string) => {
    const registered = await store.transaction(
      (repos) =>
        container.authService.register(
          repos,
          { email, password: 'Str0ngPassword!23', displayName: name, organizationName: name },
          { requestId: 'rls' },
        ),
      { system: true },
    );
    if (registered.verificationToken) {
      await store.transaction((repos) => container.authService.verifyEmail(repos, registered.verificationToken as string, { requestId: 'rls' }), { system: true });
    }
    const tenant = (await store.repos.tenants.listForUser(registered.user.id))[0]!;
    const ctx = { tenantId: tenant.id, tenantCurrency: 'USD', actorId: registered.user.id, role: 'OWNER' as const, requestId: 'rls' };
    const warehouse = (await store.repos.warehouses.list(tenant.id))[0]!;
    const customer = await store.transaction((repos) => repos.customers.create({ tenantId: tenant.id, name: `${name} buyer` }), { tenantId: tenant.id });
    const product = await store.transaction(
      (repos) => container.catalogService.createProduct(repos, ctx, { sku: `SKU-${name}`, name: `${name} widget`, priceMinor: '1000' }),
      { tenantId: tenant.id },
    );
    await store.transaction(
      (repos) => container.inventoryService.adjust(repos, ctx, { productId: product.id, warehouseId: warehouse.id, onHandDelta: 5, reason: 'rls seed' }),
      { tenantId: tenant.id },
    );
    const order = await store.transaction(
      (repos) => container.orderService.create(repos, ctx, { customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] }),
      { tenantId: tenant.id },
    );
    return { tenant, product, order };
  };

  const a = await makeTenant('owner@rls-a.example', 'Alpha');
  const b = await makeTenant('owner@rls-b.example', 'Beta');
  tenantA = a.tenant.id;
  tenantB = b.tenant.id;
  productB = b.product.id;
  orderB = b.order.id;

  // The application role: not the owner, no BYPASSRLS.
  const admin = new Client({ connectionString: OWNER_URL });
  await admin.connect();
  await admin.query(`CREATE ROLE orderflow_app LOGIN PASSWORD 'app_password' NOBYPASSRLS`);
  await admin.query('GRANT USAGE ON SCHEMA public TO orderflow_app');
  await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orderflow_app');
  await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orderflow_app');
  await admin.end();

  await store.close();
}, 120_000);

afterAll(async () => {
  await postgres?.stop();
});

const asApp = async <T>(work: (client: Client) => Promise<T>): Promise<T> => {
  const client = new Client({ connectionString: APP_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

describe('row level security (spec 09, P1)', () => {
  it('shows nothing when no tenant context is set (default deny)', async () => {
    const counts = await asApp(async (client) => {
      const products = await client.query('SELECT count(*)::int AS n FROM products');
      const orders = await client.query('SELECT count(*)::int AS n FROM orders');
      return { products: products.rows[0].n as number, orders: orders.rows[0].n as number };
    });
    expect(counts).toEqual({ products: 0, orders: 0 });
  });

  it('shows only the rows of the tenant in context', async () => {
    const rows = await asApp(async (client) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
      const products = await client.query('SELECT tenant_id FROM products');
      await client.query('COMMIT');
      return products.rows.map((row) => row.tenant_id as string);
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toBe(tenantA);
  });

  it('cannot read another tenant\'s row even with its primary key', async () => {
    const result = await asApp(async (client) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
      const product = await client.query('SELECT id FROM products WHERE id = $1', [productB]);
      const order = await client.query('SELECT id FROM orders WHERE id = $1', [orderB]);
      await client.query('COMMIT');
      return { product: product.rowCount, order: order.rowCount };
    });
    expect(result).toEqual({ product: 0, order: 0 });
  });

  it('cannot update another tenant\'s row', async () => {
    const updated = await asApp(async (client) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
      const result = await client.query(`UPDATE products SET name = 'hijacked' WHERE id = $1`, [productB]);
      await client.query('COMMIT');
      return result.rowCount;
    });
    expect(updated).toBe(0);
  });

  it('cannot insert a row for another tenant', async () => {
    await expect(
      asApp(async (client) => {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
        try {
          await client.query(
            `INSERT INTO products (id, tenant_id, sku, name, price_minor, active, created_at, updated_at)
             VALUES (gen_random_uuid(), $1, 'SMUGGLED', 'Smuggled', 100, true, now(), now())`,
            [tenantB],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }),
    ).rejects.toThrow(/row-level security/);
  });

  it('lets the worker and webhook paths see every tenant, but only with the system flag', async () => {
    const both = await asApp(async (client) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.system', 'on', true)`);
      const products = await client.query('SELECT tenant_id FROM products ORDER BY tenant_id');
      await client.query('COMMIT');
      return products.rows.map((row) => row.tenant_id as string);
    });
    expect(new Set(both)).toEqual(new Set([tenantA, tenantB]));

    // ...and the flag does not survive the transaction.
    const after = await asApp(async (client) => {
      const products = await client.query('SELECT count(*)::int AS n FROM products');
      return products.rows[0].n as number;
    });
    expect(after).toBe(0);
  });

  it('shows the same rows to the table owner, so invisibility above is the policy, not an empty table', async () => {
    const client = new Client({ connectionString: OWNER_URL });
    await client.connect();
    try {
      const products = await client.query('SELECT tenant_id FROM products ORDER BY tenant_id');
      const orders = await client.query('SELECT count(*)::int AS n FROM orders');
      expect(new Set(products.rows.map((row) => row.tenant_id as string))).toEqual(new Set([tenantA, tenantB]));
      expect(orders.rows[0].n as number).toBe(2);
    } finally {
      await client.end();
    }
  });

  it('has row level security enabled on all 18 tenant tables and the app role cannot bypass it', async () => {
    const client = new Client({ connectionString: OWNER_URL });
    await client.connect();
    try {
      const tables = await client.query(
        `SELECT relname, relrowsecurity FROM pg_class
          WHERE relname = ANY($1::text[]) AND relkind = 'r' ORDER BY relname`,
        [TENANT_TABLES],
      );
      expect(tables.rowCount).toBe(TENANT_TABLES.length);
      expect(tables.rows.filter((row) => row.relrowsecurity === false)).toEqual([]);

      const bypass = await client.query('SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = $1', ['orderflow_app']);
      expect(bypass.rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
    } finally {
      await client.end();
    }
  });

  it('keeps audit rows append-only for the application role', async () => {
    await expect(
      asApp(async (client) => {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA]);
        await client.query(`UPDATE audit_logs SET action = 'tampered'`);
        await client.query('COMMIT');
      }),
    ).rejects.toThrow(/append-only/);
  });
});
