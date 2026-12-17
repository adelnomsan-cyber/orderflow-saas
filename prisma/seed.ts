/**
 * Demo seed: two tenants, owners, catalog, stock and a few orders, all written through the
 * service layer so the seeded data obeys the same rules as real traffic.
 *
 *   DATABASE_URL=... npx tsx prisma/seed.ts
 *
 * Demo accounts (password for all: Str0ngPassword!23):
 *   owner@northwind.demo   owner of "Northwind Supply"  (USD)
 *   owner@kite.demo        owner of "Kite Hardware"     (EUR)
 */
import { createMemoryStore, createPrismaStore, type Store } from '@orderflow/db';
import { loadConfig } from '../apps/api/src/config/env';
import { createContainer } from '../apps/api/src/container';
import { createLogger } from '../apps/api/src/core/logger';

export interface SeedSummary {
  tenants: { id: string; name: string; ownerEmail: string }[];
  products: number;
  orders: number;
}

export async function seed(store: Store): Promise<SeedSummary> {
  const config = loadConfig({ ...process.env } as NodeJS.ProcessEnv);
  const container = createContainer({ config, store, logger: createLogger('silent') });
  const password = 'Str0ngPassword!23';
  const summary: SeedSummary = { tenants: [], products: 0, orders: 0 };

  const workspaces = [
    { email: 'owner@northwind.demo', organization: 'Northwind Supply', currency: 'USD', skus: ['NW-100', 'NW-200', 'NW-300'] },
    { email: 'owner@kite.demo', organization: 'Kite Hardware', currency: 'EUR', skus: ['KH-10', 'KH-20'] },
  ];

  for (const workspace of workspaces) {
    // Demo data spans two organizations, so the seed runs with the system flag: with row level
    // security enforced and no tenant context, the first membership insert is rejected (42501).
    const { user, tenantId, warehouseId, token } = await store.transaction(async (repos) => {
      const registered = await container.authService.register(
        repos,
        { email: workspace.email, password, displayName: workspace.organization, organizationName: workspace.organization },
        { requestId: 'seed' },
      );
      // Verified on creation: there is no mailbox to click a link in, and outside development
      // the API deliberately does not hand the verification token back to the caller.
      await repos.users.update(registered.user.id, { verifiedAt: new Date() });
      const tenants = await repos.tenants.listForUser(registered.user.id);
      const tenant = tenants[0];
      if (!tenant) throw new Error('seed: tenant was not created');
      if (tenant.currency !== workspace.currency) {
        await repos.tenants.findById(tenant.id);
      }
      const warehouses = await repos.warehouses.list(tenant.id);
      return {
        user: registered.user,
        tenantId: tenant.id,
        warehouseId: warehouses[0]!.id,
        token: registered.accessToken,
      };
    }, { system: true });

    const ctx = {
      tenantId,
      tenantCurrency: workspace.currency,
      actorId: user.id,
      role: 'OWNER' as const,
      requestId: 'seed',
    };

    await store.transaction(async (repos) => {
      const customer = await repos.customers.create({
        tenantId,
        name: `${workspace.organization} buyer`,
        email: `buyer@${workspace.email.split('@')[1]}`,
      });
      for (const [index, sku] of workspace.skus.entries()) {
        const product = await container.catalogService.createProduct(repos, ctx, {
          sku,
          name: `${workspace.organization} item ${index + 1}`,
          priceMinor: String((index + 1) * 1250),
        });
        summary.products += 1;
        await container.inventoryService.adjust(repos, ctx, {
          productId: product.id,
          warehouseId,
          onHandDelta: 20 - index * 5,
          reason: 'seed stock',
        });
        if (index === 0) {
          const order = await container.orderService.create(repos, ctx, {
            customerId: customer.id,
            items: [{ productId: product.id, quantity: 2 }],
          });
          summary.orders += 1;
          await container.paymentService.createAttempt(repos, ctx, order.id, { outcome: 'SUCCESS' });
        }
      }
    }, { system: true });

    summary.tenants.push({ id: tenantId, name: workspace.organization, ownerEmail: workspace.email });
    void token;
  }

  return summary;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const store = databaseUrl ? createPrismaStore(databaseUrl) : createMemoryStore();
  const summary = await seed(store);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write('Demo password for every seeded account: Str0ngPassword!23\n');
  if (store instanceof Object && 'close' in store && typeof store.close === 'function') await store.close();
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}
