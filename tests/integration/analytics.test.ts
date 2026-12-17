import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Account, TestHarness } from '../support/test-app';
import { addMember, createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

/**
 * Advanced analytics against the in-memory store, through the HTTP surface, with numbers small
 * enough to check by hand. Each assertion is a figure a shop owner would read off the screen, so
 * the point is that the figure is right and that the empty cases say "no comparison" rather than
 * inventing a zero.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

async function shop(harness: TestHarness, email: string) {
  const owner = await createAccount(harness, email);
  const customer = await createCustomer(harness, owner, 'Acme Buyer');
  const widget = await createProduct(harness, owner, { sku: 'WID-1', name: 'Widget', priceMinor: '10000' });
  const gadget = await createProduct(harness, owner, { sku: 'GAD-1', name: 'Gadget', priceMinor: '5000' });
  await receiveStock(harness, owner, widget, 20);
  await receiveStock(harness, owner, gadget, 10);
  return { owner, customer, widget, gadget };
}

const orderOf = async (
  harness: TestHarness,
  owner: Account,
  customerId: string,
  items: { productId: string; quantity: number }[],
) => {
  const res = await createOrder(harness, owner, { customerId, items });
  expect(res.status).toBe(201);
  return res.body as { id: string; totalMinor: string; createdAt: string };
};

const pay = async (harness: TestHarness, owner: Account, orderId: string, outcome: 'SUCCESS' | 'FAILURE') => {
  const res = await request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/payments`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ outcome });
  expect(res.status).toBe(201);
  return res.body as { id: string; status: string; amountMinor: string; createdAt: string };
};

const analytics = async (
  harness: TestHarness,
  owner: Account,
  range: { from?: string; to?: string } = {},
  token?: string,
) => {
  const query = new URLSearchParams();
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  return request(harness.app)
    .get(`/api/v1/tenants/${owner.tenantId}/reports/analytics?${query.toString()}`)
    .set('authorization', `Bearer ${token ?? owner.accessToken}`);
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('advanced analytics (P2, FR-10)', () => {
  it('reports captured money, paid orders and a dense daily series', async () => {
    const harness = createHarness();
    const { owner, customer, widget, gadget } = await shop(harness, 'an@a.example');

    const first = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 2 }]);
    await pay(harness, owner, first.id, 'SUCCESS');
    const second = await orderOf(harness, owner, customer, [{ productId: gadget, quantity: 1 }]);
    await pay(harness, owner, second.id, 'SUCCESS');
    const declined = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 1 }]);
    await pay(harness, owner, declined.id, 'FAILURE');

    const from = first.createdAt;
    const to = new Date(new Date(from).getTime() + 3 * DAY_MS).toISOString();
    const res = await analytics(harness, owner, { from, to });
    expect(res.status).toBe(200);

    // 2 x 10000 + 1 x 5000 captured; the declined attempt contributes nothing.
    expect(res.body.revenue).toMatchObject({
      capturedMinor: '25000',
      refundedMinor: '0',
      netMinor: '25000',
      ordersPaid: 2,
      averageOrderMinor: '12500',
      refundRatePct: 0,
    });
    expect(res.body.currency).toBe('USD');

    // Four days in the range, three of them with no money: the gaps are zeros, not missing days.
    expect(res.body.daily).toHaveLength(4);
    const firstDay = from.slice(0, 10);
    expect(res.body.daily[0]).toEqual({ date: firstDay, amountMinor: '25000' });
    expect(res.body.daily.slice(1).every((day: { amountMinor: string }) => day.amountMinor === '0')).toBe(true);

    // No previous period existed, so there is no percentage to show.
    expect(res.body.revenue.netChangePct).toBeNull();
  });

  it('ranks products by revenue and counts units across orders', async () => {
    const harness = createHarness();
    const { owner, customer, widget, gadget } = await shop(harness, 'rank@a.example');

    const one = await orderOf(harness, owner, customer, [
      { productId: widget, quantity: 1 },
      { productId: gadget, quantity: 4 },
    ]);
    await pay(harness, owner, one.id, 'SUCCESS');
    const two = await orderOf(harness, owner, customer, [{ productId: gadget, quantity: 2 }]);
    await pay(harness, owner, two.id, 'SUCCESS');

    const res = await analytics(harness, owner, { from: one.createdAt, to: new Date(new Date(one.createdAt).getTime() + DAY_MS).toISOString() });
    expect(res.status).toBe(200);
    expect(res.body.topProducts).toEqual([
      { productId: gadget, sku: 'GAD-1', name: 'Gadget', unitsSold: 6, revenueMinor: '30000' },
      { productId: widget, sku: 'WID-1', name: 'Widget', unitsSold: 1, revenueMinor: '10000' },
    ]);
  });

  it('subtracts successful refunds and reports the refund rate', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'ref@a.example');

    const order = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 2 }]);
    const payment = await pay(harness, owner, order.id, 'SUCCESS');
    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.id}/refunds`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ amountMinor: '5000' })
      .expect(201);

    const res = await analytics(harness, owner, {
      from: order.createdAt,
      to: new Date(new Date(order.createdAt).getTime() + DAY_MS).toISOString(),
    });
    expect(res.status).toBe(200);
    expect(res.body.revenue).toMatchObject({
      capturedMinor: '20000',
      refundedMinor: '5000',
      netMinor: '15000',
      ordersPaid: 1,
      refundRatePct: 25,
    });
    // The refund lands on the day the money came in, so the day reads 15000 net, not 20000.
    expect(res.body.daily[0]).toEqual({ date: order.createdAt.slice(0, 10), amountMinor: '15000' });
  });

  it('counts repeat customers', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'rep@a.example');
    const other = await createCustomer(harness, owner, 'Second Buyer');

    const one = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 1 }]);
    await pay(harness, owner, one.id, 'SUCCESS');
    const two = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 1 }]);
    await pay(harness, owner, two.id, 'SUCCESS');
    const three = await orderOf(harness, owner, other, [{ productId: widget, quantity: 1 }]);
    await pay(harness, owner, three.id, 'SUCCESS');

    const res = await analytics(harness, owner, {
      from: one.createdAt,
      to: new Date(new Date(one.createdAt).getTime() + DAY_MS).toISOString(),
    });
    expect(res.body.customers).toEqual({ customers: 2, repeat: 1, ratePct: 50 });
  });

  it('compares against the previous period of equal length', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'cmp@a.example');

    // Earlier period: 20000. Later period: 10000. The window starts at the later order, so the
    // previous window of the same length reaches back over the earlier one.
    const earlier = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 2 }]);
    await pay(harness, owner, earlier.id, 'SUCCESS');
    await tick();
    const later = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 1 }]);
    await pay(harness, owner, later.id, 'SUCCESS');

    const from = later.createdAt;
    const to = new Date(new Date(from).getTime() + 30 * DAY_MS).toISOString();
    const res = await analytics(harness, owner, { from, to });
    expect(res.status).toBe(200);
    expect(res.body.revenue.capturedMinor).toBe('10000');
    expect(res.body.revenue.netChangePct).toBe(-50);
  });

  it('reports the shelf value and the low stock count', async () => {
    const harness = createHarness();
    const { owner, customer, widget, gadget } = await shop(harness, 'stock@a.example');
    const scarce = await createProduct(harness, owner, { sku: 'SCARCE-1', name: 'Scarce', priceMinor: '1000' });
    await receiveStock(harness, owner, scarce, 2);
    const order = await orderOf(harness, owner, customer, [{ productId: widget, quantity: 2 }]);
    await pay(harness, owner, order.id, 'SUCCESS');

    const res = await analytics(harness, owner, {
      from: order.createdAt,
      to: new Date(new Date(order.createdAt).getTime() + DAY_MS).toISOString(),
    });
    expect(res.status).toBe(200);
    // Physical stock: 20 widgets at 10000, 10 gadgets at 5000, 2 scarce items at 1000. The two
    // widgets on the paid order are still on the shelf until the order ships.
    expect(res.body.stock).toEqual({ units: 32, valueMinor: '252000', lowStockCount: 1 });
    expect(gadget).toBeTruthy();
  });

  it('says there is no comparison for an empty tenant instead of reporting zeros as facts', async () => {
    const harness = createHarness();
    const { owner } = await shop(harness, 'empty@a.example');

    const res = await analytics(harness, owner, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-04T00:00:00.000Z',
    });
    expect(res.status).toBe(200);
    expect(res.body.revenue).toMatchObject({
      capturedMinor: '0',
      refundedMinor: '0',
      netMinor: '0',
      ordersPaid: 0,
      averageOrderMinor: null,
      refundRatePct: null,
      netChangePct: null,
    });
    expect(res.body.customers).toEqual({ customers: 0, repeat: 0, ratePct: null });
    expect(res.body.topProducts).toEqual([]);
    expect(res.body.daily).toHaveLength(4);
    expect(res.body.daily.every((day: { amountMinor: string }) => day.amountMinor === '0')).toBe(true);
  });

  it('keeps one tenant out of another tenant’s numbers', async () => {
    const harness = createHarness();
    const a = await shop(harness, 'iso-a@a.example');
    const b = await shop(harness, 'iso-b@a.example');

    const orderA = await orderOf(harness, a.owner, a.customer, [{ productId: a.widget, quantity: 3 }]);
    await pay(harness, a.owner, orderA.id, 'SUCCESS');
    const orderB = await orderOf(harness, b.owner, b.customer, [{ productId: b.widget, quantity: 1 }]);
    await pay(harness, b.owner, orderB.id, 'SUCCESS');

    const range = { from: orderA.createdAt, to: new Date(new Date(orderA.createdAt).getTime() + DAY_MS).toISOString() };
    const forA = await analytics(harness, a.owner, range);
    const forB = await analytics(harness, b.owner, range);
    expect(forA.body.revenue.capturedMinor).toBe('30000');
    expect(forB.body.revenue.capturedMinor).toBe('10000');
    expect(forA.body.topProducts.map((product: { sku: string }) => product.sku)).toEqual(['WID-1']);
    expect(forB.body.revenue.ordersPaid).toBe(1);
  });

  it('refuses a member without the financial reporting capability', async () => {
    const harness = createHarness();
    const { owner } = await shop(harness, 'cap@a.example');
    const staff = await addMember(harness, owner, 'cap-staff@a.example', 'STAFF');
    const res = await analytics(harness, owner, {}, staff.accessToken);
    expect(res.status).toBe(403);
  });

  it('rejects a range that runs backwards', async () => {
    const harness = createHarness();
    const { owner } = await shop(harness, 'range@a.example');
    const res = await analytics(harness, owner, {
      from: '2026-02-02T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z',
    });
    expect(res.status).toBe(422);
  });
});
