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
  VerifiedEventType,
} from './payment-provider';

export interface StripeProviderOptions {
  /** Must be a test-mode key. The constructor refuses anything that looks live. */
  readonly secretKey: string;
  /** Endpoint signing secret from the Stripe dashboard (`whsec_...`). */
  readonly webhookSecret: string;
  /** Overridable so tests can point at a local stub instead of the internet. */
  readonly apiBase?: string;
  readonly toleranceSeconds?: number;
  readonly fetchImpl?: typeof fetch;
}

interface StripeIntent {
  id: string;
  status: string;
  amount?: number;
  currency?: string;
  last_payment_error?: { code?: string } | null;
}

const STATUS_MAP: Record<string, ProviderPaymentStatus> = {
  succeeded: 'CAPTURED',
  processing: 'PENDING',
  requires_payment_method: 'PENDING',
  requires_confirmation: 'PENDING',
  requires_action: 'PENDING',
  requires_capture: 'PENDING',
  canceled: 'FAILED',
};

/**
 * Stripe adapter (P1). Test mode only: a live key is rejected at construction, so this can
 * never move real money even if the wrong variable is deployed.
 *
 * It talks to Stripe's HTTP API directly instead of pulling in the SDK, which keeps the
 * dependency surface small and makes the exact requests visible in one file. The webhook
 * signature scheme is Stripe's: `t=<unix>,v1=<hex hmac sha256 of "<t>.<raw body>">`.
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  readonly account: string;
  private readonly apiBase: string;
  private readonly toleranceSeconds: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: StripeProviderOptions) {
    if (!options.secretKey.startsWith('sk_test_')) {
      throw new Error('StripePaymentProvider refuses non-test keys; set STRIPE_SECRET_KEY to an sk_test_ key');
    }
    if (!options.webhookSecret.startsWith('whsec_')) {
      throw new Error('StripePaymentProvider needs a webhook signing secret (whsec_...)');
    }
    this.apiBase = options.apiBase ?? 'https://api.stripe.com';
    this.toleranceSeconds = options.toleranceSeconds ?? 300;
    this.fetchImpl = options.fetchImpl ?? fetch;
    // The account label keeps provider references unique across accounts in one database.
    this.account = options.secretKey.slice(0, 16);
  }

  async createPayment(input: PaymentRequest): Promise<PaymentResult> {
    const body = new URLSearchParams({
      amount: input.amountMinor.toString(),
      currency: input.currency.toLowerCase(),
      'metadata[tenantId]': input.tenantId,
      'metadata[orderId]': input.orderId,
      'metadata[attemptId]': input.attemptId,
      'automatic_payment_methods[enabled]': 'true',
    });
    const intent = await this.post<StripeIntent>('/v1/payment_intents', body, input.idempotencyKey);
    return {
      externalId: intent.id,
      status: STATUS_MAP[intent.status] ?? 'UNKNOWN',
      ...(intent.last_payment_error?.code ? { failureCode: intent.last_payment_error.code } : {}),
    };
  }

  async getStatus(externalId: string): Promise<{ status: ProviderPaymentStatus; amountMinor?: bigint; currency?: string }> {
    const intent = await this.get<StripeIntent>(`/v1/payment_intents/${encodeURIComponent(externalId)}`);
    return {
      status: STATUS_MAP[intent.status] ?? 'UNKNOWN',
      ...(typeof intent.amount === 'number' ? { amountMinor: BigInt(intent.amount) } : {}),
      ...(intent.currency ? { currency: intent.currency.toUpperCase() } : {}),
    };
  }

  async refund(input: RefundRequest): Promise<RefundResult> {
    const body = new URLSearchParams({
      payment_intent: input.externalId,
      amount: input.amountMinor.toString(),
    });
    const refund = await this.post<{ id: string; status: string }>('/v1/refunds', body, input.idempotencyKey);
    return {
      externalId: refund.id,
      status: refund.status === 'succeeded' ? 'SUCCEEDED' : refund.status === 'failed' ? 'FAILED' : 'PENDING',
    };
  }

  async cancel(externalId: string): Promise<ProviderPaymentStatus> {
    const intent = await this.post<StripeIntent>(
      `/v1/payment_intents/${encodeURIComponent(externalId)}/cancel`,
      new URLSearchParams(),
      `cancel:${externalId}`,
    );
    return STATUS_MAP[intent.status] ?? 'UNKNOWN';
  }

  /** Throws on a bad signature, a stale timestamp, or a payload that is not an event we act on. */
  verifyEvent(raw: Buffer, headers: Record<string, string | string[] | undefined>): VerifiedEvent {
    const header = first(headers['stripe-signature']);
    if (!header) throw new DomainError('UNAUTHENTICATED', 'Missing Stripe-Signature header');

    let timestamp = '';
    const signatures: string[] = [];
    for (const part of header.split(',')) {
      const [key, value] = part.split('=');
      if (key?.trim() === 't') timestamp = value?.trim() ?? '';
      if (key?.trim() === 'v1' && value) signatures.push(value.trim());
    }
    if (!timestamp || signatures.length === 0) {
      throw new DomainError('UNAUTHENTICATED', 'Malformed Stripe-Signature header');
    }
    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!Number.isFinite(age) || age > this.toleranceSeconds) {
      throw new DomainError('UNAUTHENTICATED', 'Stripe webhook timestamp is outside the tolerance window');
    }

    const expected = createHmac('sha256', this.options.webhookSecret)
      .update(`${timestamp}.`)
      .update(raw)
      .digest();
    const matches = signatures.some((signature) => {
      const given = Buffer.from(signature, 'hex');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!matches) throw new DomainError('UNAUTHENTICATED', 'Stripe webhook signature does not match');

    const payload = JSON.parse(raw.toString('utf8')) as {
      id?: string;
      type?: string;
      data?: { object?: { id?: string; amount?: number; currency?: string; payment_intent?: string } };
    };
    const type = mapEventType(payload.type);
    if (!payload.id || !type) {
      throw new DomainError('VALIDATION_FAILED', 'Stripe event is missing an id or is not one we act on', {
        eventType: payload.type ?? null,
      });
    }
    const object = payload.data?.object ?? {};
    const externalId = type === 'payment.refunded' ? object.payment_intent : object.id;
    if (!externalId) {
      throw new DomainError('VALIDATION_FAILED', 'Stripe event does not carry a payment reference');
    }
    return {
      eventId: payload.id,
      type,
      providerAccount: this.account,
      externalId,
      ...(typeof object.amount === 'number' ? { amountMinor: BigInt(object.amount) } : {}),
      ...(object.currency ? { currency: object.currency.toUpperCase() } : {}),
      occurredAt: new Date(),
    };
  }

  /** Test/demo helper mirroring the mock provider's signer, using Stripe's scheme. */
  signForTest(raw: Buffer, timestamp = Math.floor(Date.now() / 1000)): string {
    const signature = createHmac('sha256', this.options.webhookSecret).update(`${timestamp}.`).update(raw).digest('hex');
    return `t=${timestamp},v1=${signature}`;
  }

  private async post<T>(path: string, body: URLSearchParams, idempotencyKey: string): Promise<T> {
    const response = await this.fetchImpl(`${this.apiBase}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.options.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': idempotencyKey,
      },
      body: body.toString(),
    });
    return this.parse<T>(response, path);
  }

  private async get<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${this.apiBase}${path}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${this.options.secretKey}` },
    });
    return this.parse<T>(response, path);
  }

  private async parse<T>(response: Response, path: string): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      throw new DomainError('CONFLICT', 'Stripe rejected the request', {
        path,
        status: response.status,
        // Stripe error bodies carry no card data; keep the code and message only.
        stripeError: safeError(text),
      });
    }
    return JSON.parse(text) as T;
  }
}

const mapEventType = (type: string | undefined): VerifiedEventType | null => {
  switch (type) {
    case 'payment_intent.succeeded':
      return 'payment.captured';
    case 'payment_intent.payment_failed':
    case 'payment_intent.canceled':
      return 'payment.failed';
    case 'charge.refunded':
      return 'payment.refunded';
    default:
      return null;
  }
};

const safeError = (text: string): { code?: string; message?: string } => {
  try {
    const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
    return { code: parsed.error?.code, message: parsed.error?.message };
  } catch {
    return {};
  }
};

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;
