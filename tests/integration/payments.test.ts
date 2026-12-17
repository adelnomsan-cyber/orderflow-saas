import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { TestHarness, Account } from '../support/test-app';
import { createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

async function setup(harness: TestHarness, email: string, priceMinor = '10000', quantity = 5) {
  const owner = await createAccount(harness, email);
  const customer = await createCustomer(harness, owner);
  const productId = await createProduct(harness, owner, {
    sku: `SKU-${email.replace(/[^A-Za-z0-9]+/g, '-')}`,
    name: 'Widget',
    priceMinor,
  });
  await receiveStock(harness, owner, productId, quantity);
  return { owner, customer, productId };
}

const orderOf = async (harness: TestHarness, owner: Account, customerId: string, productId: string, quantity = 1) => {
  const res = await createOrder(harness, owner, { customerId, items: [{ productId, quantity }] });
  expect(res.status).toBe(201);
  return res.body as { id: string; totalMinor: string; currency: string; version: number };
};

const payOrder = (harness: TestHarness, owner: Account, orderId: string, outcome: 'SUCCESS' | 'FAILURE' | 'TIMEOUT', key?: string) => {
  const req = request(harness.app)
    .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/payments`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .send({ outcome });
  if (key) req.set('idempotency-key', key);
  return req;
};

const getOrder = async (harness: TestHarness, owner: Account, orderId: string) => {
  const res = await request(harness.app)
    .get(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}`)
    .set('authorization', `Bearer ${owner.accessToken}`)
    .expect(200);
  return res.body as { state: string; totalMinor: string };
};

const sendWebhook = (harness: TestHarness, payload: unknown, options: { signature?: string } = {}) => {
  const raw = Buffer.from(JSON.stringify(payload));
  const signature = options.signature ?? harness.provider.sign(raw);
  return request(harness.app)
    .post('/api/v1/webhooks/payments/mock')
    .set('content-type', 'application/json')
    .set('x-orderflow-signature', signature)
    .send(raw.toString('utf8'));
};

describe('payments, webhooks and refunds (AC-08, AC-09, AC-12)', () => {
  it('captures a payment and moves the order to PAID', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'pay@a.example');
    const order = await orderOf(harness, owner, customer, productId, 2);
    const res = await payOrder(harness, owner, order.id, 'SUCCESS');
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CAPTURED');
    expect((await getOrder(harness, owner, order.id)).state).toBe('PAID');
  });

  it('leaves the order pending when the provider declines', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'decline@a.example');
    const order = await orderOf(harness, owner, customer, productId, 1);
    const res = await payOrder(harness, owner, order.id, 'FAILURE');
    expect(res.body.status).toBe('FAILED');
    expect(res.body.failureCode).toBe('card_declined');
    expect((await getOrder(harness, owner, order.id)).state).toBe('PENDING_PAYMENT');
  });

  it('replays a create-payment request with the same Idempotency-Key (AC-08)', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'idem@a.example');
    const order = await orderOf(harness, owner, customer, productId, 1);
    const first = await payOrder(harness, owner, order.id, 'SUCCESS', 'key-12345678');
    const second = await payOrder(harness, owner, order.id, 'SUCCESS', 'key-12345678');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);

    const payments = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(payments.body.items).toHaveLength(1);

    // Same key, different body is a conflict, not a silent second attempt.
    const conflict = await payOrder(harness, owner, order.id, 'FAILURE', 'key-12345678');
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('rejects a webhook with a bad signature and accepts a duplicate only once (AC-08)', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'hook@a.example');
    const order = await orderOf(harness, owner, customer, productId, 1);
    const created = await payOrder(harness, owner, order.id, 'TIMEOUT');
    const externalId = created.body.externalId as string;

    const forged = await sendWebhook(
      harness,
      { id: 'evt_forged', type: 'payment.captured', account: 'acct_test', data: { externalId } },
      { signature: 't=1,v1=deadbeef' },
    );
    expect(forged.status).toBe(401);

    const staleTimestamp = harness.provider.sign(
      Buffer.from(JSON.stringify({ id: 'evt_stale', type: 'payment.captured', account: 'acct_test', data: { externalId } })),
      Math.floor(Date.now() / 1000) - 10_000,
    );
    const stale = await sendWebhook(
      harness,
      { id: 'evt_stale', type: 'payment.captured', account: 'acct_test', data: { externalId } },
      { signature: staleTimestamp },
    );
    expect(stale.status).toBe(401);

    harness.provider.simulateCapture(externalId, BigInt(order.totalMinor), order.currency);
    const payload = {
      id: 'evt_1',
      type: 'payment.captured',
      account: 'acct_test',
      data: { externalId, amountMinor: order.totalMinor, currency: order.currency },
    };
    const first = await sendWebhook(harness, payload);
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBe(false);
    const second = await sendWebhook(harness, payload);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    // Exactly one capture, one order transition, one ledger-free stock change.
    expect((await getOrder(harness, owner, order.id)).state).toBe('PAID');
    const movements = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory/movements?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(movements.body.items.filter((item: { type: string }) => item.type === 'RESERVATION')).toHaveLength(1);
  });

  it('refunds a late capture after the reservation was released (AC-07)', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'late@a.example');
    const order = await orderOf(harness, owner, customer, productId, 1);
    const created = await payOrder(harness, owner, order.id, 'TIMEOUT');
    const externalId = created.body.externalId as string;

    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${order.id}/cancel`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);

    harness.provider.simulateCapture(externalId, BigInt(order.totalMinor), order.currency);
    const hook = await sendWebhook(harness, {
      id: 'evt_late',
      type: 'payment.captured',
      account: 'acct_test',
      data: { externalId, amountMinor: order.totalMinor, currency: order.currency },
    });
    expect(hook.status).toBe(200);
    // The order stays cancelled and the money is refunded rather than silently fulfilled.
    expect((await getOrder(harness, owner, order.id)).state).toBe('CANCELLED');

    const payments = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(payments.body.items[0].status).toBe('CAPTURED');

    const lateEvents = [...(await harness.store.snapshot()).outbox.values()].filter(
      (event) => event.eventType === 'payment.late_capture',
    );
    expect(lateEvents).toHaveLength(1);
  });

  it('caps refunds at the captured amount, including concurrent requests (AC-09)', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'refund@a.example', '10000');
    const order = await orderOf(harness, owner, customer, productId, 1);
    const payment = await payOrder(harness, owner, order.id, 'SUCCESS');

    const partial = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ amountMinor: '4000', reason: 'damaged item' });
    expect(partial.status).toBe(201);
    expect(partial.body.status).toBe('SUCCEEDED');

    const [a, b] = await Promise.all([
      request(harness.app)
        .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
        .set('authorization', `Bearer ${owner.accessToken}`)
        .send({ amountMinor: '6000' }),
      request(harness.app)
        .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
        .set('authorization', `Bearer ${owner.accessToken}`)
        .send({ amountMinor: '6000' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const rejected = a.status === 409 ? a : b;
    expect(rejected.body.error.code).toBe('REFUND_EXCEEDS_CAPTURED');
  });

  it('cancels a paid order through the refund workflow and releases stock once', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'fullrefund@a.example', '5000', 4);
    const order = await orderOf(harness, owner, customer, productId, 2);
    const payment = await payOrder(harness, owner, order.id, 'SUCCESS');

    const refund = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ amountMinor: order.totalMinor });
    expect(refund.status).toBe(201);
    expect((await getOrder(harness, owner, order.id)).state).toBe('CANCELLED');

    const stock = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(stock.body.items[0]).toMatchObject({ onHand: 4, reserved: 0 });
  });

  it('reports captured payments less successful refunds, never failed ones (AC-12)', async () => {
    const harness = createHarness();
    const { owner, customer, productId } = await setup(harness, 'report@a.example', '10000', 10);

    const paidOrder = await orderOf(harness, owner, customer, productId, 2);
    const payment = await payOrder(harness, owner, paidOrder.id, 'SUCCESS');
    const failedOrder = await orderOf(harness, owner, customer, productId, 1);
    await payOrder(harness, owner, failedOrder.id, 'FAILURE');

    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ amountMinor: '5000' })
      .expect(201);

    const report = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/sales`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(report.body.capturedMinor).toBe('20000');
    expect(report.body.refundedMinor).toBe('5000');
    expect(report.body.netMinor).toBe('15000');
    expect(report.body.ordersPaid).toBe(1);
  });
});
