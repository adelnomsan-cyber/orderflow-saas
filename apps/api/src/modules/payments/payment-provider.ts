export type ProviderPaymentStatus = 'PENDING' | 'CAPTURED' | 'FAILED' | 'UNKNOWN';

export interface PaymentRequest {
  readonly tenantId: string;
  readonly orderId: string;
  readonly attemptId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly idempotencyKey: string;
  readonly outcome?: 'SUCCESS' | 'FAILURE' | 'TIMEOUT';
}

export interface PaymentResult {
  readonly externalId: string;
  readonly status: ProviderPaymentStatus;
  readonly failureCode?: string;
  /** Where to send the customer to pay, when the provider hosts the payment page. */
  readonly redirectUrl?: string;
}

export interface RefundRequest {
  readonly externalId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly idempotencyKey: string;
}

export interface RefundResult {
  readonly externalId: string;
  readonly status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
}

export type VerifiedEventType = 'payment.captured' | 'payment.failed' | 'payment.refunded';

export interface VerifiedEvent {
  readonly eventId: string;
  readonly type: VerifiedEventType;
  readonly providerAccount: string;
  readonly externalId: string;
  /**
   * The provider's own transaction id, when the provider has one distinct from the reference we
   * created. Persisted so refunds still work after the process that saw the callback is gone.
   */
  readonly providerTransactionId?: string;
  readonly amountMinor?: bigint;
  readonly currency?: string;
  readonly occurredAt: Date;
}

/**
 * The adapter contract from spec 07. PaymentService depends only on this interface; the
 * mock and a future Stripe adapter are interchangeable behind the factory.
 */
export interface PaymentProvider {
  readonly name: string;
  readonly account: string;
  createPayment(input: PaymentRequest): Promise<PaymentResult>;
  getStatus(externalId: string): Promise<{ status: ProviderPaymentStatus; amountMinor?: bigint; currency?: string }>;
  refund(input: RefundRequest): Promise<RefundResult>;
  cancel(externalId: string): Promise<ProviderPaymentStatus>;
  /** Throws when the signature or timestamp is not valid. */
  verifyEvent(raw: Buffer, headers: Record<string, string | string[] | undefined>): VerifiedEvent;
}
