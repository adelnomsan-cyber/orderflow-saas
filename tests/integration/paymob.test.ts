import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../apps/api/src/app';
import { createContainer } from '../../apps/api/src/container';
import { createLogger } from '../../apps/api/src/core/logger';
import { PaymobPaymentProvider } from '../../apps/api/src/modules/payments/paymob-payment-provider';
import { createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

/**
 * Paymob adapter.
 *
 * No request reaches Paymob from this suite: the merchant account exists, but there is no
 * Integration ID yet and no network from here. What is exercised is everything up to the wire -
 * the exact intention request the adapter builds (against a stub answering with Paymob's
 * response shape), the status mapping, the refund call, and the callback signature, which is
 * Paymob's own scheme: HMAC-SHA512 over the documented fields concatenated in order, compared
 * with the `hmac` query parameter (developers.paymob.com, "HMAC Transaction Callback").
 *
 * The test cards are the ones Paymob publishes for test integration IDs: Mastercard
 * 5123456789012346 and 5123450000000008, Visa 4111111111111111, all name "Test Account",
 * expiry 01/39, CVV 123.
 */
const HMAC_SECRET = 'paymob_test_hmac_secret';
const SECRET_KEY = 'paymob_test_secret_key';
const PUBLIC_KEY = 'paymob_test_public_key';
const INTEGRATION_ID = '4211';

interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
}

const createProvider = (
  overrides: Partial<ConstructorParameters<typeof PaymobPaymentProvider>[0]> = {},
): { provider: PaymobPaymentProvider; requests: RecordedRequest[] } => {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    requests.push({
      method: init?.method ?? 'GET',
      path: target.replace('https://accept.paymob.test', ''),
      authorization: (init?.headers as Record<string, string> | undefined)?.authorization,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const respond = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/v1/intention/')) {
      return respond(201, { id: 'intention_1', client_secret: 'cs_test_123', intention_order_id: 987654 });
    }
    if (target.includes('/api/acceptance/void_refund/refund')) {
      return respond(200, { id: 555, pending: false, success: true, amount_cents: 2500 });
    }
    if (target.includes('/api/acceptance/transactions/')) {
      return respond(200, { id: 555, success: true, pending: false, amount_cents: 2500, currency: 'EGP' });
    }
    return respond(404, { detail: 'not found' });
  }) as unknown as typeof fetch;

  const provider = new PaymobPaymentProvider({
    secretKey: SECRET_KEY,
    publicKey: PUBLIC_KEY,
    hmacSecret: HMAC_SECRET,
    integrationId: INTEGRATION_ID,
    baseUrl: 'https://accept.paymob.test',
    fetchImpl,
    ...overrides,
  });
  return { provider, requests };
};

/** A transaction callback in Paymob's POST shape, with the Mastercard test card as the source. */
const transactionCallback = (overrides: Record<string, unknown> = {}) => ({
  type: 'TRANSACTION',
  obj: {
    id: 555123,
    amount_cents: 2500,
    created_at: '2026-06-13T11:33:44.592345',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    integration_id: Number(INTEGRATION_ID),
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 987654 },
    owner: 2346,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
    ...overrides,
  },
});

const sign = (body: unknown): string =>
  createHmac('sha512', HMAC_SECRET).update(new PaymobPaymentProvider({
    secretKey: SECRET_KEY,
    publicKey: PUBLIC_KEY,
    hmacSecret: HMAC_SECRET,
    integrationId: INTEGRATION_ID,
  }).signedMessage(body as Record<string, unknown>)).digest('hex');

describe('Paymob adapter', () => {
  it('refuses to construct without a secret key or an HMAC secret', () => {
    expect(() => new PaymobPaymentProvider({ secretKey: '', publicKey: PUBLIC_KEY, hmacSecret: HMAC_SECRET })).toThrow(/PAYMOB_SECRET_KEY/);
    expect(() => new PaymobPaymentProvider({ secretKey: SECRET_KEY, publicKey: PUBLIC_KEY, hmacSecret: '' })).toThrow(/PAYMOB_HMAC_SECRET/);
  });

  it('refuses live mode unless it is asked for explicitly', () => {
    expect(() => new PaymobPaymentProvider({ secretKey: SECRET_KEY, publicKey: PUBLIC_KEY, hmacSecret: HMAC_SECRET, mode: 'live' })).toThrow(/test mode/);
    expect(() => new PaymobPaymentProvider({ secretKey: SECRET_KEY, publicKey: PUBLIC_KEY, hmacSecret: HMAC_SECRET, mode: 'live', allowLive: true })).not.toThrow();
  });

  it('says what is missing when there is no Integration ID yet', async () => {
    const { provider } = createProvider({ integrationId: undefined });
    await expect(
      provider.createPayment({ tenantId: 't', orderId: 'o', attemptId: 'a', amountMinor: 2500n, currency: 'EGP', idempotencyKey: 'k' }),
    ).rejects.toThrow(/PAYMOB_INTEGRATION_ID/);
  });

  it('creates an intention with the documented body and returns the checkout URL', async () => {
    const { provider, requests } = createProvider();
    const result = await provider.createPayment({
      tenantId: 'tenant-1',
      orderId: 'order-1',
      attemptId: 'attempt-1',
      amountMinor: 2500n,
      currency: 'EGP',
      idempotencyKey: 'key-1',
    });

    expect(result.externalId).toBe('order:987654');
    expect(result.status).toBe('PENDING');
    expect(result.redirectUrl).toBe(
      'https://accept.paymob.test/unifiedcheckout/?publicKey=paymob_test_public_key&clientSecret=cs_test_123',
    );

    expect(requests).toHaveLength(1);
    const sent = requests[0]!;
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/intention/');
    expect(sent.authorization).toBe(`Token ${SECRET_KEY}`);
    const body = JSON.parse(sent.body) as Record<string, unknown>;
    expect(body.amount).toBe(2500);
    expect(body.currency).toBe('EGP');
    expect(body.payment_methods).toEqual([Number(INTEGRATION_ID)]);
    expect(body.special_reference).toBe('tenant-1:order-1:attempt-1');
    expect(body.items).toEqual([{ name: 'Order order-1', amount: 2500, quantity: 1 }]);
    expect((body.billing_data as Record<string, unknown>).phone_number).toBeDefined();
  });

  it('signs exactly the fields Paymob lists, in order', () => {
    const { provider } = createProvider();
    expect(provider.signedMessage(transactionCallback())).toBe(
      '25002026-06-13T11:33:44.592345EGPfalsefalse5551234211truefalsefalsefalsetruefalse9876542346false2346MasterCardcardtrue',
    );
  });

  it('accepts a correctly signed callback and maps a captured card payment', () => {
    const { provider } = createProvider();
    const raw = Buffer.from(JSON.stringify(transactionCallback()));
    const event = provider.verifyEvent(raw, { hmac: sign(transactionCallback()) });
    expect(event).toMatchObject({
      eventId: 'paymob:555123',
      type: 'payment.captured',
      externalId: 'order:987654',
      providerTransactionId: '555123',
      amountMinor: 2500n,
      currency: 'EGP',
    });
  });

  it('rejects a callback whose amount was changed after signing', () => {
    const { provider } = createProvider();
    const hmac = sign(transactionCallback());
    const tampered = Buffer.from(JSON.stringify(transactionCallback({ amount_cents: 99 })));
    expect(() => provider.verifyEvent(tampered, { hmac })).toThrow(/hmac does not match/);
  });

  it('rejects a callback with no hmac at all', () => {
    const { provider } = createProvider();
    expect(() => provider.verifyEvent(Buffer.from(JSON.stringify(transactionCallback())), {})).toThrow(/Missing Paymob hmac/);
  });

  it('reads the flat GET callback shape as well', () => {
    const { provider } = createProvider();
    const flat = {
      amount_cents: 2500,
      created_at: '2026-06-13T11:33:44.592345',
      currency: 'EGP',
      error_occured: false,
      has_parent_transaction: false,
      id: 555123,
      integration_id: Number(INTEGRATION_ID),
      is_3d_secure: true,
      is_auth: false,
      is_capture: false,
      is_refunded: false,
      is_standalone_payment: true,
      is_voided: false,
      order_id: 987654,
      owner: 2346,
      pending: false,
      source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
      success: true,
    };
    const raw = Buffer.from(JSON.stringify(flat));
    const event = provider.verifyEvent(raw, { hmac: sign(flat) });
    expect(event).toMatchObject({ type: 'payment.captured', externalId: 'order:987654' });
  });

  it('maps a declined card to a failed payment and a refunded transaction to a refund', () => {
    const { provider } = createProvider();
    const declined = transactionCallback({ success: false, error_occured: true, pending: false });
    expect(provider.verifyEvent(Buffer.from(JSON.stringify(declined)), { hmac: sign(declined) }).type).toBe('payment.failed');

    const refunded = transactionCallback({ is_refunded: true });
    expect(provider.verifyEvent(Buffer.from(JSON.stringify(refunded)), { hmac: sign(refunded) }).type).toBe('payment.refunded');
  });

  it('refunds by the transaction id it learned from the callback', async () => {
    const { provider, requests } = createProvider();
    const callback = transactionCallback();
    provider.verifyEvent(Buffer.from(JSON.stringify(callback)), { hmac: sign(callback) });

    const refund = await provider.refund({ externalId: 'order:987654', amountMinor: 2500n, currency: 'EGP', idempotencyKey: 'r1' });
    expect(refund).toEqual({ externalId: '555', status: 'SUCCEEDED' });

    const sent = requests.at(-1)!;
    expect(sent.path).toBe('/api/acceptance/void_refund/refund');
    expect(JSON.parse(sent.body)).toEqual({ transaction_id: '555123', amount_cents: 2500 });
  });

  it('explains itself when a refund has no transaction id yet', async () => {
    const { provider } = createProvider();
    await expect(
      provider.refund({ externalId: 'order:987654', amountMinor: 2500n, currency: 'EGP', idempotencyKey: 'r2' }),
    ).rejects.toThrow(/keyed by transaction id/);
  });

  it('reports the provider status for a transaction id', async () => {
    const { provider } = createProvider();
    await expect(provider.getStatus('txn:555')).resolves.toEqual({ status: 'CAPTURED', amountMinor: 2500n, currency: 'EGP' });
    await expect(provider.getStatus('order:unknown')).resolves.toEqual({ status: 'UNKNOWN' });
  });

  it('records the transaction id on the payment, so a refund works from a process that never saw the callback', async () => {
    const first = createProvider();
    const harness = createHarness(
      {
        PAYMENT_PROVIDER: 'paymob',
        PAYMOB_SECRET_KEY: SECRET_KEY,
        PAYMOB_PUBLIC_KEY: PUBLIC_KEY,
        PAYMOB_HMAC_SECRET: HMAC_SECRET,
        PAYMOB_INTEGRATION_ID: INTEGRATION_ID,
      },
      { payments: first.provider },
    );

    const owner = await createAccount(harness, 'paymob@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'PAYMOB-1', name: 'Widget', priceMinor: '2500' });
    await receiveStock(harness, owner, productId, 5);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    expect(order.status).toBe(201);

    const payment = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(payment.status).toBe(201);
    expect(payment.body.status).toBe('PENDING');
    expect(payment.body.externalId).toBe('order:987654');

    // Paymob reports the capture with its signature in the query string. The currency is the
    // tenant's, which the service checks against the attempt.
    const callback = transactionCallback({ currency: 'USD' });
    const hook = await request(harness.app)
      .post('/api/v1/webhooks/payments/paymob')
      .query({ hmac: sign(callback) })
      .set('content-type', 'application/json')
      .send(JSON.stringify(callback));
    expect(hook.status).toBe(200);

    const paid = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(paid.body.state).toBe('PAID');

    // The transaction id is now on the payment row, not only in the adapter's memory.
    const payments = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const recorded = (payments.body.items ?? payments.body) as { id: string; providerTransactionId: string | null }[];
    expect(recorded[0]?.providerTransactionId).toBe('555123');

    // A different provider instance - as after a restart - has never seen the callback, and the
    // refund still goes to the right transaction because the id came from the database.
    const fresh = createProvider();
    const restarted = createContainer({
      config: harness.config,
      store: harness.store,
      payments: fresh.provider,
      logger: createLogger('silent'),
    });
    const refund = await request(createApp(restarted))
      .post(`/api/v1/tenants/${owner.tenantId}/payments/${payment.body.id}/refunds`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ amountMinor: '2500', reason: 'customer changed their mind' });
    expect(refund.status).toBe(201);
    expect(refund.body.status).toBe('SUCCEEDED');

    const refundCall = fresh.requests.at(-1)!;
    expect(refundCall.path).toBe('/api/acceptance/void_refund/refund');
    expect(JSON.parse(refundCall.body)).toEqual({ transaction_id: '555123', amount_cents: 2500 });
    // The instance that received the callback was not asked to refund.
    expect(first.requests.filter((call) => call.path.includes('refund'))).toHaveLength(0);
  });
});
