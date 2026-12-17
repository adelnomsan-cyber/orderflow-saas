import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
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

interface MockPaymentState {
  status: ProviderPaymentStatus;
  amountMinor: bigint;
  currency: string;
}

const SIGNATURE_HEADER = 'x-orderflow-signature';
const TOLERANCE_SECONDS = 300;

/**
 * Deterministic mock provider (FR-06): success, failure and timeout outcomes, a signed
 * webhook format that mirrors a real provider's (timestamp + HMAC over the raw body), and
 * provider-side state so out-of-order events can be reconciled against "provider truth".
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  private readonly payments = new Map<string, MockPaymentState>();
  private readonly refunds = new Map<string, RefundResult['status']>();

  constructor(
    readonly account: string,
    private readonly webhookSecret: string,
  ) {}

  async createPayment(input: PaymentRequest): Promise<PaymentResult> {
    const externalId = `mock_pi_${randomUUID()}`;
    const outcome = input.outcome ?? 'SUCCESS';
    if (outcome === 'TIMEOUT') {
      // The provider may still capture later; the merchant must treat this as unknown.
      this.payments.set(externalId, {
        status: 'UNKNOWN',
        amountMinor: input.amountMinor,
        currency: input.currency,
      });
      return { externalId, status: 'UNKNOWN' };
    }
    if (outcome === 'FAILURE') {
      this.payments.set(externalId, {
        status: 'FAILED',
        amountMinor: input.amountMinor,
        currency: input.currency,
      });
      return { externalId, status: 'FAILED', failureCode: 'card_declined' };
    }
    this.payments.set(externalId, {
      status: 'CAPTURED',
      amountMinor: input.amountMinor,
      currency: input.currency,
    });
    return { externalId, status: 'CAPTURED' };
  }

  async getStatus(externalId: string) {
    const state = this.payments.get(externalId);
    if (!state) return { status: 'UNKNOWN' as ProviderPaymentStatus };
    return { status: state.status, amountMinor: state.amountMinor, currency: state.currency };
  }

  async refund(input: RefundRequest): Promise<RefundResult> {
    const externalId = `mock_re_${randomUUID()}`;
    const state = this.payments.get(input.externalId);
    if (!state || state.status !== 'CAPTURED') {
      this.refunds.set(externalId, 'FAILED');
      return { externalId, status: 'FAILED' };
    }
    this.refunds.set(externalId, 'SUCCEEDED');
    return { externalId, status: 'SUCCEEDED' };
  }

  async cancel(externalId: string): Promise<ProviderPaymentStatus> {
    const state = this.payments.get(externalId);
    if (!state) return 'UNKNOWN';
    if (state.status === 'CAPTURED') return 'CAPTURED';
    this.payments.set(externalId, { ...state, status: 'FAILED' });
    return 'FAILED';
  }

  verifyEvent(raw: Buffer, headers: Record<string, string | string[] | undefined>): VerifiedEvent {
    const header = first(headers[SIGNATURE_HEADER]);
    if (!header) throw new DomainError('UNAUTHENTICATED', 'Missing webhook signature');
    const parts = Object.fromEntries(
      header.split(',').map((part) => {
        const [key, value] = part.split('=');
        return [key?.trim() ?? '', value?.trim() ?? ''];
      }),
    );
    const timestamp = Number(parts.t);
    const signature = parts.v1;
    if (!Number.isFinite(timestamp) || !signature) {
      throw new DomainError('UNAUTHENTICATED', 'Malformed webhook signature header');
    }
    const ageSeconds = Math.abs(Date.now() / 1000 - timestamp);
    if (ageSeconds > TOLERANCE_SECONDS) {
      throw new DomainError('UNAUTHENTICATED', 'Webhook timestamp is outside the tolerance window');
    }
    const expected = createHmac('sha256', this.webhookSecret).update(`${timestamp}.`).update(raw).digest('hex');
    const given = Buffer.from(signature, 'hex');
    const want = Buffer.from(expected, 'hex');
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      throw new DomainError('UNAUTHENTICATED', 'Webhook signature does not match');
    }
    const payload = JSON.parse(raw.toString('utf8')) as {
      id?: string;
      type?: string;
      account?: string;
      data?: { externalId?: string; amountMinor?: string; currency?: string; occurredAt?: string };
    };
    const type = payload.type as VerifiedEventType | undefined;
    if (!payload.id || !type || !payload.data?.externalId) {
      throw new DomainError('VALIDATION_FAILED', 'Webhook payload is missing required fields');
    }
    return {
      eventId: payload.id,
      type,
      providerAccount: payload.account ?? this.account,
      externalId: payload.data.externalId,
      ...(payload.data.amountMinor !== undefined ? { amountMinor: BigInt(payload.data.amountMinor) } : {}),
      ...(payload.data.currency !== undefined ? { currency: payload.data.currency } : {}),
      occurredAt: payload.data.occurredAt ? new Date(payload.data.occurredAt) : new Date(),
    };
  }

  /** Test/demo helper: sign a raw body exactly as a provider would. */
  sign(raw: Buffer, timestamp = Math.floor(Date.now() / 1000)): string {
    const signature = createHmac('sha256', this.webhookSecret).update(`${timestamp}.`).update(raw).digest('hex');
    return `t=${timestamp},v1=${signature}`;
  }

  /** Test/demo helper: force provider-side state, e.g. to simulate a late capture. */
  simulateCapture(externalId: string, amountMinor: bigint, currency: string): void {
    this.payments.set(externalId, { status: 'CAPTURED', amountMinor, currency });
  }
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;
