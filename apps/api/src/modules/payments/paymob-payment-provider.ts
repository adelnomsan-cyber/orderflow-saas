import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '@orderflow/domain';
import type {
  PaymentProvider,
  PaymentRequest,
  PaymentResult,
  ProviderPaymentStatus,
  RefundRequest,
  RefundResult,
  VerifiedEvent,
} from './payment-provider';

export interface PaymobProviderOptions {
  /** PAYMOB_SECRET_KEY, from the merchant dashboard. Used as `Authorization: Token <key>`. */
  readonly secretKey: string;
  /** PAYMOB_PUBLIC_KEY, only needed to build the Unified Checkout URL. */
  readonly publicKey: string;
  /** PAYMOB_HMAC_SECRET, used to verify transaction callbacks. */
  readonly hmacSecret: string;
  /** PAYMOB_INTEGRATION_ID. Optional so the adapter can be wired before the ID exists. */
  readonly integrationId?: string;
  /** `test` unless the deployment explicitly opts into live money. */
  readonly mode?: 'test' | 'live';
  /** Required alongside mode: 'live'; Paymob keys do not say which one they are. */
  readonly allowLive?: boolean;
  readonly baseUrl?: string;
  readonly notificationUrl?: string;
  readonly redirectionUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

/**
 * The callback fields Paymob signs, in the exact order their documentation lists them
 * (developers.paymob.com, "HMAC Transaction Callback", last updated 1 June 2026):
 *
 *   amount_cents created_at currency error_occured has_parent_transaction
 *   obj.id | id   integration_id is_3d_secure is_auth is_capture is_refunded
 *   is_standalone_payment is_voided order.id | order_id owner pending
 *   source_data.pan source_data.sub_type source_data.type success
 *
 * `error_occured` is Paymob's own spelling. POST callbacks nest the transaction under `obj`
 * and name the order `order.id`; GET callbacks are flat and name them `id` and `order_id`.
 */
const SIGNED_FIELDS_POST = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'obj.id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

const SIGNED_FIELDS_GET = SIGNED_FIELDS_POST.map((field) =>
  field === 'obj.id' ? 'id' : field === 'order.id' ? 'order_id' : field,
);

interface PaymobIntention {
  id?: string;
  client_secret?: string;
  intention_order_id?: number | string;
}

interface PaymobTransaction {
  id?: number | string;
  success?: boolean;
  pending?: boolean;
  is_refunded?: boolean;
  error_occured?: boolean;
  amount_cents?: number | string;
  currency?: string;
  created_at?: string;
  order?: { id?: number | string };
}

/**
 * Paymob adapter (P1), behind the same PaymentProvider interface as the mock and Stripe.
 *
 * Payment creation uses the Intention API, which Paymob documents as the supported flow
 * (the older auth-token / order / payment-key sequence is deprecated). Callback verification
 * uses Paymob's own scheme: HMAC-SHA512 over the listed fields concatenated in order, compared
 * with the `hmac` query parameter.
 *
 * Paymob test and live credentials are not distinguishable from the key itself, so the guard is
 * explicit instead of clever: the adapter is in test mode unless `mode: 'live'` is passed, and
 * the composition root only passes that when PAYMOB_MODE=live.
 */
export class PaymobPaymentProvider implements PaymentProvider {
  readonly name = 'paymob';
  readonly account: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly mode: 'test' | 'live';
  /**
   * Paymob refunds take a transaction id, which only exists once the customer has paid, while
   * the payment attempt is created before that. Verified callbacks fill this in, keyed by order
   * id, so a refund issued in the same process can find it.
   */
  private readonly transactionByOrder = new Map<string, string>();

  constructor(private readonly options: PaymobProviderOptions) {
    if (!options.secretKey) throw new Error('PaymobPaymentProvider needs PAYMOB_SECRET_KEY');
    if (!options.hmacSecret) throw new Error('PaymobPaymentProvider needs PAYMOB_HMAC_SECRET to verify callbacks');
    this.mode = options.mode ?? 'test';
    if (this.mode === 'live' && options.allowLive !== true) {
      throw new Error('PaymobPaymentProvider is in test mode; pass allowLive (PAYMOB_ALLOW_LIVE=true) to move real money');
    }
    this.baseUrl = (options.baseUrl ?? 'https://accept.paymob.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    // The account label keeps provider references unique when a database has several accounts.
    this.account = options.integrationId ? `paymob:${options.integrationId}` : 'paymob:unconfigured';
  }

  /** A checkout URL for the customer, and the order id Paymob will send back in the callback. */
  async createPayment(input: PaymentRequest): Promise<PaymentResult> {
    const integrationId = this.options.integrationId;
    if (!integrationId) {
      throw new DomainError(
        'PRECONDITION_FAILED',
        'Paymob needs an Integration ID before it can take a payment; set PAYMOB_INTEGRATION_ID from the merchant dashboard (Developers, Payment Integrations)',
      );
    }
    const amountCents = Number(input.amountMinor);
    const intention = await this.post<PaymobIntention>('/v1/intention/', {
      amount: amountCents,
      currency: input.currency,
      payment_methods: [Number(integrationId)],
      items: [{ name: `Order ${input.orderId}`, amount: amountCents, quantity: 1 }],
      billing_data: {
        first_name: 'OrderFlow',
        last_name: 'Customer',
        phone_number: '01000000000',
        email: 'customer@orderflow.local',
      },
      // Returned in the callback as merchant_order_id, so the tenant and attempt survive a
      // restart of this process.
      special_reference: `${input.tenantId}:${input.orderId}:${input.attemptId}`,
      ...(this.options.notificationUrl ? { notification_url: this.options.notificationUrl } : {}),
      ...(this.options.redirectionUrl ? { redirection_url: this.options.redirectionUrl } : {}),
    });
    const orderId = intention.intention_order_id;
    if (!intention.client_secret || orderId === undefined) {
      throw new DomainError('INTERNAL', 'Paymob did not return a client secret and order id');
    }
    return {
      externalId: `order:${orderId}`,
      status: 'PENDING',
      redirectUrl: this.checkoutUrlFor(intention.client_secret),
    };
  }

  /** The checkout URL for an intent, for the client to redirect to. */
  checkoutUrlFor(clientSecret: string): string {
    return `${this.baseUrl}/unifiedcheckout/?publicKey=${encodeURIComponent(this.options.publicKey)}&clientSecret=${encodeURIComponent(clientSecret)}`;
  }

  async getStatus(externalId: string): Promise<{ status: ProviderPaymentStatus; amountMinor?: bigint; currency?: string }> {
    const transactionId = this.resolveTransactionId(externalId);
    if (!transactionId) return { status: 'UNKNOWN' };
    const transaction = await this.get<PaymobTransaction>(`/api/acceptance/transactions/${encodeURIComponent(transactionId)}`);
    return {
      status: this.statusOf(transaction),
      ...(transaction.amount_cents !== undefined ? { amountMinor: BigInt(transaction.amount_cents) } : {}),
      ...(transaction.currency ? { currency: transaction.currency.toUpperCase() } : {}),
    };
  }

  async refund(input: RefundRequest): Promise<RefundResult> {
    const transactionId = this.resolveTransactionId(input.externalId);
    if (!transactionId) {
      throw new DomainError(
        'PRECONDITION_FAILED',
        'Paymob refunds are keyed by transaction id, which is only known after the transaction callback; pass txn:<id> or refund from the same process that received the callback',
      );
    }
    const refund = await this.post<{ id?: number | string; pending?: boolean; success?: boolean }>(
      '/api/acceptance/void_refund/refund',
      { transaction_id: transactionId, amount_cents: Number(input.amountMinor) },
    );
    return {
      externalId: String(refund.id ?? transactionId),
      status: refund.success === true && refund.pending !== true ? 'SUCCEEDED' : refund.success === false ? 'FAILED' : 'PENDING',
    };
  }

  async cancel(externalId: string): Promise<ProviderPaymentStatus> {
    const transactionId = this.resolveTransactionId(externalId);
    if (!transactionId) return 'UNKNOWN';
    await this.post('/api/acceptance/void_refund/void', { transaction_id: transactionId });
    return 'FAILED';
  }

  /**
   * Verifies the `hmac` query parameter against the documented field list, then maps the
   * transaction onto an event the service acts on. Throws when the signature does not match.
   */
  verifyEvent(raw: Buffer, headers: Record<string, string | string[] | undefined>): VerifiedEvent {
    const signature = headerValue(headers, 'hmac');
    if (!signature) throw new DomainError('UNAUTHENTICATED', 'Missing Paymob hmac');
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new DomainError('VALIDATION_FAILED', 'Paymob callback body is not JSON');
    }
    const transaction = (body.obj ?? body) as PaymobTransaction;
    const fields = body.obj ? SIGNED_FIELDS_POST : SIGNED_FIELDS_GET;
    const message = fields.map((field) => this.rawField(body, transaction, field)).join('');
    const expected = createHmac('sha512', this.options.hmacSecret).update(message).digest('hex');
    const given = Buffer.from(signature.toLowerCase(), 'utf8');
    const wanted = Buffer.from(expected, 'utf8');
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      throw new DomainError('UNAUTHENTICATED', 'Paymob callback hmac does not match');
    }

    const orderId = String(transaction.order?.id ?? body.order_id ?? '');
    if (!orderId) throw new DomainError('VALIDATION_FAILED', 'Paymob callback has no order id');
    const transactionId = String(transaction.id ?? '');
    if (transactionId) this.rememberTransaction(orderId, transactionId);

    const type = transaction.is_refunded === true
      ? 'payment.refunded'
      : transaction.success === true && transaction.pending !== true
        ? 'payment.captured'
        : 'payment.failed';
    return {
      eventId: transactionId ? `paymob:${transactionId}` : `paymob:order:${orderId}`,
      type,
      providerAccount: this.account,
      externalId: `order:${orderId}`,
      ...(transactionId ? { providerTransactionId: transactionId } : {}),
      ...(transaction.amount_cents !== undefined ? { amountMinor: BigInt(transaction.amount_cents) } : {}),
      ...(transaction.currency ? { currency: transaction.currency.toUpperCase() } : {}),
      occurredAt: transaction.created_at ? new Date(transaction.created_at) : new Date(),
    };
  }

  /** Builds the exact string Paymob signs. Exposed so a test can prove the field order. */
  signedMessage(body: Record<string, unknown>): string {
    const transaction = (body.obj ?? body) as PaymobTransaction;
    const fields = body.obj ? SIGNED_FIELDS_POST : SIGNED_FIELDS_GET;
    return fields.map((field) => this.rawField(body, transaction, field)).join('');
  }

  /** Test helper: the hmac Paymob would send for this body. */
  signForTest(body: Record<string, unknown>): string {
    return createHmac('sha512', this.options.hmacSecret).update(this.signedMessage(body)).digest('hex');
  }

  private rawField(body: Record<string, unknown>, transaction: PaymobTransaction, field: string): string {
    const read = (path: string): unknown => {
      if (path.startsWith('obj.')) return (body.obj as Record<string, unknown> | undefined)?.[path.slice(4)];
      if (path.startsWith('source_data.')) {
        const source = (transaction as unknown as { source_data?: Record<string, unknown> }).source_data;
        return source?.[path.slice('source_data.'.length)];
      }
      if (path.startsWith('order.')) return transaction.order?.[path.slice('order.'.length) as 'id'];
      if (path === 'id') return body.obj ? transaction.id : body.id;
      if (path === 'order_id') return body.order_id;
      return body[path] ?? (transaction as Record<string, unknown>)[path];
    };
    const value = read(field);
    if (value === undefined || value === null) return '';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return String(value);
  }

  private statusOf(transaction: PaymobTransaction): ProviderPaymentStatus {
    if (transaction.is_refunded === true) return 'FAILED';
    if (transaction.success === true && transaction.pending !== true) return 'CAPTURED';
    if (transaction.pending === true) return 'PENDING';
    if (transaction.success === false) return 'FAILED';
    return 'UNKNOWN';
  }

  private resolveTransactionId(externalId: string): string | null {
    if (externalId.startsWith('txn:')) return externalId.slice(4);
    if (externalId.startsWith('order:')) return this.transactionByOrder.get(externalId.slice(6)) ?? null;
    return /^\d+$/.test(externalId) ? externalId : null;
  }

  private rememberTransaction(orderId: string, transactionId: string): void {
    // Bounded so a long-lived process cannot grow this map without limit.
    if (this.transactionByOrder.size > 5_000) this.transactionByOrder.clear();
    this.transactionByOrder.set(orderId, transactionId);
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Token ${this.options.secretKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new DomainError('INTERNAL', `Paymob ${path} returned ${response.status}: ${text.slice(0, 200)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  private async get<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { authorization: `Token ${this.options.secretKey}` },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new DomainError('INTERNAL', `Paymob ${path} returned ${response.status}: ${text.slice(0, 200)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}
