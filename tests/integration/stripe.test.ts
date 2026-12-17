import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StripePaymentProvider } from '../../apps/api/src/modules/payments/stripe-payment-provider';
import { createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

/**
 * Stripe adapter, test mode.
 *
 * No request reaches Stripe from this suite: there is no Stripe account and no test keys in
 * this environment. What is exercised is everything up to the wire - the exact HTTP requests
 * the adapter builds (against a local stub that answers with Stripe's response shape), the
 * status mapping, and the webhook signature scheme, which is Stripe's own
 * (`t=<unix>,v1=<hmac sha256 of "<t>.<raw body>">`), signed here with a locally generated
 * endpoint secret.
 */
const WEBHOOK_SECRET = 'whsec_test_local_signing_secret';
const SECRET_KEY = 'sk_test_local_not_a_real_key';

interface RecordedRequest {
  method: string;
  path: string;
  body: string;
  idempotencyKey: string | undefined;
}

const stub: { server: Server | null; requests: RecordedRequest[]; base: string; intents: Map<string, { status: string; amount: number }> } = {
  server: null,
  requests: [],
  base: '',
  intents: new Map(),
};

beforeAll(async () => {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      stub.requests.push({
        method: req.method ?? 'GET',
        path: req.url ?? '',
        body,
        idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/v1/payment_intents') {
        const params = new URLSearchParams(body);
        const id = `pi_stub_${stub.intents.size + 1}`;
        stub.intents.set(id, { status: 'requires_payment_method', amount: Number(params.get('amount')) });
        res.end(JSON.stringify({ id, status: 'requires_payment_method', amount: Number(params.get('amount')), currency: params.get('currency') }));
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/v1/payment_intents/')) {
        const id = req.url.split('/').pop() as string;
        const intent = stub.intents.get(id);
        res.end(JSON.stringify({ id, status: intent?.status ?? 'requires_payment_method', amount: intent?.amount ?? 0, currency: 'usd' }));
        return;
      }
      if (req.method === 'POST' && req.url?.endsWith('/cancel')) {
        const id = req.url.split('/')[3] as string;
        stub.intents.set(id, { status: 'canceled', amount: stub.intents.get(id)?.amount ?? 0 });
        res.end(JSON.stringify({ id, status: 'canceled' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/refunds') {
        res.end(JSON.stringify({ id: 're_stub_1', status: 'succeeded' }));
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { code: 'resource_missing', message: 'stub: unknown route' } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stub.server = server;
  stub.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    if (!stub.server) return resolve();
    stub.server.close(() => resolve());
  });
});

const provider = () =>
  new StripePaymentProvider({
    secretKey: SECRET_KEY,
    webhookSecret: WEBHOOK_SECRET,
    apiBase: stub.base,
    toleranceSeconds: 300,
  });

describe('Stripe adapter (test mode)', () => {
  it('refuses a live key at construction', () => {
    expect(
      () => new StripePaymentProvider({ secretKey: ['sk', 'live', 'placeholder'].join('_'), webhookSecret: WEBHOOK_SECRET }),
    ).toThrowError(/refuses non-test keys/);
    expect(() => new StripePaymentProvider({ secretKey: SECRET_KEY, webhookSecret: 'not_a_secret' })).toThrowError(
      /webhook signing secret/,
    );
  });

  it('creates a payment intent with Stripe\'s parameters and an idempotency key', async () => {
    const stripe = provider();
    const result = await stripe.createPayment({
      tenantId: '11111111-1111-4111-8111-111111111111',
      orderId: '22222222-2222-4222-8222-222222222222',
      attemptId: 'attempt-1',
      amountMinor: 2500n,
      currency: 'USD',
      idempotencyKey: 'idem-key-1',
    });
    expect(result.status).toBe('PENDING');
    expect(result.externalId).toMatch(/^pi_stub_/);

    const sent = stub.requests.at(-1)!;
    expect(sent.path).toBe('/v1/payment_intents');
    expect(sent.idempotencyKey).toBe('idem-key-1');
    const params = new URLSearchParams(sent.body);
    expect(params.get('amount')).toBe('2500');
    expect(params.get('currency')).toBe('usd');
    expect(params.get('metadata[orderId]')).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('maps provider status and issues refunds through the API', async () => {
    const stripe = provider();
    const created = await stripe.createPayment({
      tenantId: 't',
      orderId: 'o',
      attemptId: 'a',
      amountMinor: 1000n,
      currency: 'USD',
      idempotencyKey: 'idem-2',
    });
    stub.intents.set(created.externalId, { status: 'succeeded', amount: 1000 });
    const status = await stripe.getStatus(created.externalId);
    expect(status).toEqual({ status: 'CAPTURED', amountMinor: 1000n, currency: 'USD' });

    const refund = await stripe.refund({
      externalId: created.externalId,
      amountMinor: 400n,
      currency: 'USD',
      idempotencyKey: 'refund-1',
    });
    expect(refund).toEqual({ externalId: 're_stub_1', status: 'SUCCEEDED' });
    const sent = stub.requests.at(-1)!;
    expect(sent.path).toBe('/v1/refunds');
    expect(new URLSearchParams(sent.body).get('payment_intent')).toBe(created.externalId);
  });

  it('verifies a signed event with Stripe\'s scheme and rejects a tampered one', () => {
    const stripe = provider();
    const raw = Buffer.from(
      JSON.stringify({
        id: 'evt_1',
        type: 'payment_intent.succeeded',
        data: { object: { id: 'pi_stub_9', amount: 2500, currency: 'usd' } },
      }),
    );
    const signature = stripe.signForTest(raw);
    const event = stripe.verifyEvent(raw, { 'stripe-signature': signature });
    expect(event).toMatchObject({
      eventId: 'evt_1',
      type: 'payment.captured',
      externalId: 'pi_stub_9',
      amountMinor: 2500n,
      currency: 'USD',
    });

    const tampered = Buffer.from(raw.toString().replace('2500', '9900'));
    expect(() => stripe.verifyEvent(tampered, { 'stripe-signature': signature })).toThrowError(/does not match/);

    const stale = stripe.signForTest(raw, Math.floor(Date.now() / 1000) - 10_000);
    expect(() => stripe.verifyEvent(raw, { 'stripe-signature': stale })).toThrowError(/tolerance window/);

    expect(() => stripe.verifyEvent(raw, {})).toThrowError(/Missing Stripe-Signature/);
  });

  it('maps refund and failure events, and ignores event types it does not act on', () => {
    const stripe = provider();
    const refundEvent = Buffer.from(
      JSON.stringify({ id: 'evt_r', type: 'charge.refunded', data: { object: { payment_intent: 'pi_stub_7', amount: 500 } } }),
    );
    expect(stripe.verifyEvent(refundEvent, { 'stripe-signature': stripe.signForTest(refundEvent) })).toMatchObject({
      type: 'payment.refunded',
      externalId: 'pi_stub_7',
    });

    const ignored = Buffer.from(JSON.stringify({ id: 'evt_x', type: 'customer.created', data: { object: {} } }));
    expect(() => stripe.verifyEvent(ignored, { 'stripe-signature': stripe.signForTest(ignored) })).toThrowError(
      /not one we act on/,
    );
  });

  it('takes an order from pending to paid on a signed Stripe webhook', async () => {
    const stripe = provider();
    const harness = createHarness(
      { PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: SECRET_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET },
      { payments: stripe },
    );
    const owner = await createAccount(harness, 'stripe@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'STRIPE-1', name: 'Widget', priceMinor: '2500' });
    await receiveStock(harness, owner, productId, 5);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    expect(order.status).toBe(201);

    const payment = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(payment.status).toBe(201);
    expect(payment.body.status).toBe('PENDING');

    // The provider then reports the capture, signed the way Stripe signs it.
    const raw = Buffer.from(
      JSON.stringify({
        id: 'evt_capture_1',
        type: 'payment_intent.succeeded',
        data: { object: { id: payment.body.externalId, amount: 2500, currency: 'usd' } },
      }),
    );
    const hook = await request(harness.app)
      .post('/api/v1/webhooks/payments/stripe')
      .set('content-type', 'application/json')
      .set('stripe-signature', stripe.signForTest(raw))
      .send(raw.toString('utf8'));
    expect(hook.status).toBe(200);

    const after = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(after.body.state).toBe('PAID');

    // A replayed delivery is a no-op, and a forged one is refused.
    const replay = await request(harness.app)
      .post('/api/v1/webhooks/payments/stripe')
      .set('content-type', 'application/json')
      .set('stripe-signature', stripe.signForTest(raw))
      .send(raw.toString('utf8'));
    expect(replay.body.duplicate).toBe(true);

    const forged = await request(harness.app)
      .post('/api/v1/webhooks/payments/stripe')
      .set('content-type', 'application/json')
      .set('stripe-signature', 't=1,v1=deadbeef')
      .send(raw.toString('utf8'));
    expect(forged.status).toBe(401);
  });
});
