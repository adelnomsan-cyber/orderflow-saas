/**
 * Idempotent demo data for the hosted demo.
 *
 * The full seed (prisma/seed.ts) is deliberately not idempotent: it stops on a duplicate email,
 * which is right for a developer running it once. The hosted demo restarts on every cold start
 * and re-runs its entrypoint, so this one checks whether the demo workspace exists and does
 * nothing if it does.
 *
 * The data is chosen so the app is not empty on first load: two workspaces, five products with
 * stock, and orders in different states (paid, processing, shipped, delivered) so the dashboard,
 * the order list and the reports all have something real to show.
 */
import type { Store } from '@orderflow/db';
import { createContainer } from '../apps/api/src/container';
import { loadConfig } from '../apps/api/src/config/env';
import { createLogger } from '../apps/api/src/core/logger';
import { seed } from './seed';

const DEMO_EMAIL = 'owner@northwind.demo';

export interface DemoSeedResult {
  readonly created: boolean;
  readonly tenants: number;
  readonly orders: number;
}

export async function seedDemo(store: Store, log: (message: string) => void): Promise<DemoSeedResult> {
  const existing = await store.transaction((repos) => repos.users.findByNormalizedEmail(DEMO_EMAIL), { system: true });
  if (existing) {
    const tenants = await store.transaction((repos) => repos.tenants.listForUser(existing.id), { system: true });
    log(`demo data already present for ${DEMO_EMAIL}; leaving it alone`);
    return { created: false, tenants: tenants.length, orders: 0 };
  }

  const config = loadConfig({ ...process.env } as NodeJS.ProcessEnv);
  const container = createContainer({ config, store, logger: createLogger('silent') });
  const summary = await seed(store);

  // The seed creates one paid order per workspace. Give the dashboard a few states to show.
  const owner = await store.transaction((repos) => repos.users.findByNormalizedEmail(DEMO_EMAIL), { system: true });
  const tenants = owner ? await store.transaction((repos) => repos.tenants.listForUser(owner.id), { system: true }) : [];
  const tenant = tenants[0];
  let orders = summary.orders;
  if (owner && tenant) {
    const ctx = {
      tenantId: tenant.id,
      tenantCurrency: tenant.currency,
      actorId: owner.id,
      role: 'OWNER' as const,
      requestId: 'demo-seed',
    };
    const customers = await store.transaction((repos) => repos.customers.list(tenant.id, { limit: 1 }), { tenantId: tenant.id });
    const products = await store.transaction((repos) => repos.products.list(tenant.id, { limit: 3 }), { tenantId: tenant.id });
    const customerId = customers.items[0]?.id;
    // One live code and one used code, so the discounts screen and a discounted order have
    // something real in them on a cold start.
    await store.transaction(
      (repos) =>
        container.discountService.create(repos, ctx, {
          code: 'WELCOME10',
          kind: 'PERCENTAGE',
          percent: 10,
          minOrderMinor: '1000',
          usageLimit: 100,
        }),
      { tenantId: tenant.id },
    );
    await store.transaction(
      (repos) =>
        container.discountService.create(repos, ctx, {
          code: 'SUMMER-25',
          kind: 'PERCENTAGE',
          percent: 25,
          endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      { tenantId: tenant.id },
    );
    if (customerId && products.items.length > 0) {
      const path: ('PAID' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED')[] = ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'];
      for (const [index, target] of path.entries()) {
        const product = products.items[index % products.items.length]!;
        const order = await store.transaction(
          (repos) =>
            container.orderService.create(repos, ctx, {
              customerId,
              items: [{ productId: product.id, quantity: 2 }],
              // The first order carries a code, so a receipt with a discount line is visible
              // in the demo without anyone having to create one first.
              ...(index === 0 ? { discountCode: 'WELCOME10' } : {}),
            }),
          { tenantId: tenant.id },
        );
        await store.transaction(
          (repos) => container.paymentService.createAttempt(repos, ctx, order.id, { outcome: 'SUCCESS' }),
          { tenantId: tenant.id },
        );
        if (target !== 'PAID') {
          await store.transaction((repos) => container.orderService.transition(repos, ctx, order.id, 'PROCESSING'), { tenantId: tenant.id });
        }
        if (target === 'SHIPPED' || target === 'DELIVERED') {
          await store.transaction((repos) => container.orderService.transition(repos, ctx, order.id, 'SHIPPED'), { tenantId: tenant.id });
        }
        if (target === 'DELIVERED') {
          await store.transaction((repos) => container.orderService.transition(repos, ctx, order.id, 'DELIVERED'), { tenantId: tenant.id });
        }
        orders += 1;
      }
    }
  }
  log(`demo data created: ${summary.tenants.length} workspaces, ${summary.products} products, ${orders} orders`);
  return { created: true, tenants: summary.tenants.length, orders };
}
