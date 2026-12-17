import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Account, TestHarness } from '../support/test-app';
import { addMember, createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

/**
 * Discounts end to end through the HTTP surface: what the customer owes, what the provider
 * captures, what a refund can return, and what the reports say afterwards. The money path is the
 * point of this file, so every failure mode gets its own assertion.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

async function shop(harness: TestHarness, email: string) {
  const owner = await createAccount(harness, email);
  const customer = await createCustomer(harness, owner, 'Acme Buyer');
  const widget = await createProduct(harness, owner, { sku: 'WID-1', name: 'Widget', priceMinor: '10000' });
  const gadget = await createProduct(harness, owner, { sku: 'GAD-1', name: 'Gadget', priceMinor: '5000' });
  await receiveStock(harness, owner, widget, 50);
  await receiveStock(harness, owner, gadget, 50);
  return { owner, customer, widget, gadget };
}

const createDiscount = (harness: TestHarness, owner: Account, body: Record<string, unknown>, token?: string) =>
  request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/discounts`)
    .set('authorization', `Bearer ${token ?? owner.accessToken}`)
    .send(body);

const listDiscounts = (harness: TestHarness, owner: Account, query = '') =>
  request(harness.app)
    .get(`/api/v1/tenants/${owner.tenantId}/discounts${query}`)
    .set('authorization', `Bearer ${owner.accessToken}`);

const placeOrder = async (
  harness: TestHarness,
  owner: Account,
  body: { customerId: string; items: { productId: string; quantity: number }[]; discountCode?: string },
) => createOrder(harness, owner, body as never);

const pay = (harness: TestHarness, owner: Account, orderId: string, outcome: 'SUCCESS' | 'FAILURE' = 'SUCCESS') =>
  request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/payments`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ outcome });

const refund = (harness: TestHarness, owner: Account, paymentId: string, amountMinor: string) =>
  request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/payments/${paymentId}/refunds`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ amountMinor });

const applyCode = (harness: TestHarness, owner: Account, orderId: string, code: string) =>
  request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/discount`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ code });

describe('discounts: the money', () => {
  it('takes a percentage off the order and captures only the discounted amount', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'disc@a.example');
    await createDiscount(harness, owner, { code: 'TEN', kind: 'PERCENTAGE', percent: 10 }).expect(201);

    const order = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 2 }],
      discountCode: 'ten',
    });
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({
      subtotalMinor: '20000',
      discountMinor: '2000',
      discountCode: 'TEN',
      totalMinor: '18000',
    });

    const payment = await pay(harness, owner, order.body.id);
    expect(payment.status).toBe(201);
    expect(payment.body.amountMinor).toBe('18000');
    expect(payment.body.status).toBe('CAPTURED');
  });

  it('takes a fixed amount off and never more than the order is worth', async () => {
    const harness = createHarness();
    const { owner, customer, gadget } = await shop(harness, 'fixed@a.example');
    await createDiscount(harness, owner, { code: 'BIG', kind: 'FIXED_AMOUNT', amountMinor: '200000' }).expect(201);

    const order = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: gadget, quantity: 1 }],
      discountCode: 'BIG',
    });
    // 50.00 order, 2000.00 code: refused rather than left free with nothing to pay.
    expect(order.status).toBe(422);
    expect(order.body.error.code).toBe('DISCOUNT_ZERO_TOTAL');
  });

  it('refunds against the discounted amount, not the list price', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'refund@a.example');
    await createDiscount(harness, owner, { code: 'HALF', kind: 'PERCENTAGE', percent: 50 }).expect(201);

    const order = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 2 }],
      discountCode: 'HALF',
    });
    expect(order.body.totalMinor).toBe('10000');
    const payment = await pay(harness, owner, order.body.id);
    expect(payment.body.amountMinor).toBe('10000');

    // More than was captured is refused: the ceiling follows the money, not the list price.
    const over = await refund(harness, owner, payment.body.id, '10001');
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('REFUND_EXCEEDS_CAPTURED');

    const full = await refund(harness, owner, payment.body.id, '10000');
    expect(full.status).toBe(201);
    expect(full.body.amountMinor).toBe('10000');
  });

  it('gives the use back when the order is cancelled', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'cancel@a.example');
    const code = await createDiscount(harness, owner, {
      code: 'ONCE',
      kind: 'PERCENTAGE',
      percent: 10,
      usageLimit: 1,
    }).expect(201);

    const first = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 1 }],
      discountCode: 'ONCE',
    });
    expect(first.status).toBe(201);

    const blocked = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 1 }],
      discountCode: 'ONCE',
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('DISCOUNT_EXHAUSTED');

    // Cancelling the first order returns the single use: the code was never really spent.
    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${first.body.id}/cancel`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);
    const listed = await listDiscounts(harness, owner);
    expect(listed.body.items[0]).toMatchObject({ id: code.body.id, usage: 0 });

    const allowed = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 1 }],
      discountCode: 'ONCE',
    });
    expect(allowed.status).toBe(201);
    expect(allowed.body.discountMinor).toBe('1000');
  });
});

describe('discounts: the refusals', () => {
  it('refuses an unknown code and an inactive one, with different codes', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'unknown@a.example');
    const inactive = await createDiscount(harness, owner, { code: 'OLD', kind: 'PERCENTAGE', percent: 10 }).expect(201);
    await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/discounts/${inactive.body.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ active: false })
      .expect(200);

    const items = [{ productId: widget, quantity: 1 }];
    const missing = await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'NOPE' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('DISCOUNT_NOT_FOUND');

    const dead = await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'OLD' });
    expect(dead.status).toBe(409);
    expect(dead.body.error.code).toBe('DISCOUNT_INACTIVE');
  });

  it('refuses an expired code and one that has not started', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'window@a.example');
    const now = Date.now();
    await createDiscount(harness, owner, {
      code: 'PAST',
      kind: 'PERCENTAGE',
      percent: 10,
      startsAt: new Date(now - 10 * DAY_MS).toISOString(),
      endsAt: new Date(now - DAY_MS).toISOString(),
    }).expect(201);
    await createDiscount(harness, owner, {
      code: 'SOON',
      kind: 'PERCENTAGE',
      percent: 10,
      startsAt: new Date(now + DAY_MS).toISOString(),
    }).expect(201);

    const items = [{ productId: widget, quantity: 1 }];
    const expired = await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'PAST' });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('DISCOUNT_EXPIRED');

    const early = await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'SOON' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('DISCOUNT_NOT_STARTED');
  });

  it('refuses an order below the minimum', async () => {
    const harness = createHarness();
    const { owner, customer, gadget } = await shop(harness, 'min@a.example');
    await createDiscount(harness, owner, {
      code: 'BIGSPEND',
      kind: 'PERCENTAGE',
      percent: 10,
      minOrderMinor: '100000',
    }).expect(201);

    const small = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: gadget, quantity: 1 }],
      discountCode: 'BIGSPEND',
    });
    expect(small.status).toBe(422);
    expect(small.body.error.code).toBe('DISCOUNT_MINIMUM_NOT_MET');
    expect(small.body.error.details).toMatchObject({ minOrderMinor: '100000', subtotalMinor: '5000' });
  });

  it('enforces a per-customer limit without punishing anyone else', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'per@a.example');
    const other = await createCustomer(harness, owner, 'Second Buyer');
    await createDiscount(harness, owner, {
      code: 'WELCOME',
      kind: 'PERCENTAGE',
      percent: 10,
      perCustomerLimit: 1,
    }).expect(201);

    const items = [{ productId: widget, quantity: 1 }];
    expect((await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'WELCOME' })).status).toBe(201);
    const again = await placeOrder(harness, owner, { customerId: customer, items, discountCode: 'WELCOME' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('DISCOUNT_CUSTOMER_LIMIT');
    expect((await placeOrder(harness, owner, { customerId: other, items, discountCode: 'WELCOME' })).status).toBe(201);
  });

  it('refuses a second code on an order that already has one', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'stack@a.example');
    await createDiscount(harness, owner, { code: 'FIRST', kind: 'PERCENTAGE', percent: 10 }).expect(201);
    await createDiscount(harness, owner, { code: 'SECOND', kind: 'PERCENTAGE', percent: 20 }).expect(201);

    const order = await placeOrder(harness, owner, {
      customerId: customer,
      items: [{ productId: widget, quantity: 1 }],
      discountCode: 'FIRST',
    });
    expect(order.status).toBe(201);

    const second = await applyCode(harness, owner, order.body.id, 'SECOND');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DISCOUNT_ALREADY_APPLIED');
    // And the order is untouched: no half-applied second discount.
    const fetched = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(fetched.body).toMatchObject({ discountCode: 'FIRST', discountMinor: '1000', totalMinor: '9000' });
  });

  it('applies a code to an existing order before any money moves, and not after', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'late@a.example');
    await createDiscount(harness, owner, { code: 'LATE', kind: 'PERCENTAGE', percent: 10 }).expect(201);

    const order = await placeOrder(harness, owner, { customerId: customer, items: [{ productId: widget, quantity: 1 }] });
    expect(order.body.totalMinor).toBe('10000');

    const applied = await applyCode(harness, owner, order.body.id, 'late');
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ subtotalMinor: '10000', discountMinor: '1000', totalMinor: '9000' });
    const payment = await pay(harness, owner, order.body.id);
    expect(payment.body.amountMinor).toBe('9000');

    // The same order is now paid; a code cannot rewrite a receipt. The state check fires first,
    // which is the honest reason: money has moved, whatever else is true about the order.
    const afterPayment = await applyCode(harness, owner, order.body.id, 'LATE');
    expect(afterPayment.status).toBe(409);
    expect(afterPayment.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('refuses to reprice an order with a payment attempt in flight', async () => {
    const harness = createHarness();
    const { owner, customer, widget } = await shop(harness, 'inflight@a.example');
    await createDiscount(harness, owner, { code: 'RACE', kind: 'PERCENTAGE', percent: 10 }).expect(201);

    const order = await placeOrder(harness, owner, { customerId: customer, items: [{ productId: widget, quantity: 1 }] });
    const attempt = await pay(harness, owner, order.body.id, 'FAILURE');
    expect(attempt.body.status).toBe('FAILED');

    // A failed attempt leaves a payment row: the amount the provider saw is fixed, so no repricing.
    const late = await applyCode(harness, owner, order.body.id, 'RACE');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('keeps discount management behind its own capability', async () => {
    const harness = createHarness();
    const { owner } = await shop(harness, 'cap@a.example');
    const staff = await addMember(harness, owner, 'cap-staff@a.example', 'STAFF');
    const forbidden = await createDiscount(harness, owner, { code: 'STAFF', kind: 'PERCENTAGE', percent: 10 }, staff.accessToken);
    expect(forbidden.status).toBe(403);
    const list = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/discounts`)
      .set('authorization', `Bearer ${staff.accessToken}`);
    expect(list.status).toBe(403);
  });

  it('rejects a duplicate code and an invalid one', async () => {
    const harness = createHarness();
    const { owner } = await shop(harness, 'dup@a.example');
    await createDiscount(harness, owner, { code: 'DUPE', kind: 'PERCENTAGE', percent: 10 }).expect(201);
    const duplicate = await createDiscount(harness, owner, { code: 'dupe', kind: 'PERCENTAGE', percent: 20 });
    expect(duplicate.status).toBe(409);
    const invalid = await createDiscount(harness, owner, { code: 'has space', kind: 'PERCENTAGE', percent: 10 });
    expect(invalid.status).toBe(422);
    const wrongKind = await createDiscount(harness, owner, { code: 'NOPERCENT', kind: 'PERCENTAGE' });
    expect(wrongKind.status).toBe(422);
  });

  it('keeps one tenant’s codes out of another tenant', async () => {
    const harness = createHarness();
    const a = await shop(harness, 'iso-a@a.example');
    const b = await shop(harness, 'iso-b@a.example');
    await createDiscount(harness, a.owner, { code: 'ONLYA', kind: 'PERCENTAGE', percent: 10 }).expect(201);

    const listedForB = await listDiscounts(harness, b.owner);
    expect(listedForB.body.items).toEqual([]);
    const usedByB = await placeOrder(harness, b.owner, {
      customerId: b.customer,
      items: [{ productId: b.widget, quantity: 1 }],
      discountCode: 'ONLYA',
    });
    expect(usedByB.status).toBe(404);
  });
});

describe('discounts: the reports', () => {
  it('reports the discount, and the sales and analytics figures agree', async () => {
    const harness = createHarness();
    const { owner, customer, widget, gadget } = await shop(harness, 'report@a.example');
    await createDiscount(harness, owner, { code: 'TEN', kind: 'PERCENTAGE', percent: 10 }).expect(201);

    const order = await placeOrder(harness, owner, {
      customerId: customer,
      items: [
        { productId: widget, quantity: 2 },
        { productId: gadget, quantity: 1 },
      ],
      discountCode: 'TEN',
    });
    expect(order.body).toMatchObject({ subtotalMinor: '25000', discountMinor: '2500', totalMinor: '22500' });
    const payment = await pay(harness, owner, order.body.id);
    await refund(harness, owner, payment.body.id, '500').expect(201);

    const range = {
      from: order.body.createdAt as string,
      to: new Date(new Date(order.body.createdAt as string).getTime() + DAY_MS).toISOString(),
    };
    const sales = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/sales`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(sales.body).toMatchObject({
      capturedMinor: '22500',
      refundedMinor: '500',
      discountMinor: '2500',
      netMinor: '22000',
    });

    const analytics = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/analytics?from=${range.from}&to=${range.to}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(analytics.body.revenue).toMatchObject({
      capturedMinor: '22500',
      refundedMinor: '500',
      discountMinor: '2500',
      netMinor: '22000',
      ordersPaid: 1,
    });
    expect(analytics.body.revenue.netMinor).toBe(sales.body.netMinor);

    // Product revenue is what was paid, not list price: 200.00 and 50.00 less the 25.00 discount
    // spread proportionally (20.00 and 5.00), so the products sum to the captured 225.00.
    const products = analytics.body.topProducts as { sku: string; revenueMinor: string }[];
    expect(products).toEqual([
      { productId: expect.any(String), sku: 'WID-1', name: 'Widget', unitsSold: 2, revenueMinor: '18000' },
      { productId: expect.any(String), sku: 'GAD-1', name: 'Gadget', unitsSold: 1, revenueMinor: '4500' },
    ]);
    const productTotal = products.reduce((sum, product) => sum + BigInt(product.revenueMinor), 0n);
    expect(productTotal).toBe(22500n);
  });
});
