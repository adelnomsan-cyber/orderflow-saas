import {
  assertCan,
  assertRefundWithinCaptured,
  classifyIdempotency,
  conflict,
  hashRequest,
  idempotencyConflictError,
  idempotencyInProgressError,
  notFound,
  remainingRefundableMinor,
  toMinor,
  validationFailed,
} from '@orderflow/domain';
import type { PaymentRecord, RefundRecord, Repositories } from '@orderflow/db';
import type { AppConfig } from '../../config/env';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';
import type { OrderService } from '../orders/order-service';
import type { PaymentProvider, VerifiedEvent } from './payment-provider';

export interface CreatePaymentResult {
  readonly payment: PaymentRecord;
  readonly replayed: boolean;
}

/**
 * Payments, refunds and webhook reconciliation (FR-06, FR-08; AC-07 to AC-09).
 *
 * Order state is only advanced by a verified capture, never by a browser redirect; every
 * provider call carries an idempotency key; refunds are locked and capped by the captured
 * amount; duplicate or out-of-order webhooks converge on provider truth.
 */
export class PaymentService {
  constructor(
    private readonly provider: PaymentProvider,
    private readonly orders: OrderService,
    private readonly config: AppConfig,
  ) {}

  async createAttempt(
    repos: Repositories,
    ctx: TenantContext,
    orderId: string,
    options: { outcome?: 'SUCCESS' | 'FAILURE' | 'TIMEOUT'; idempotencyKey?: string } = {},
  ): Promise<CreatePaymentResult> {
    assertCan(ctx.role, 'orders.write');
    const operation = 'payment.create';
    let idempotencyId: string | null = null;
    if (options.idempotencyKey) {
      const requestHash = hashRequest({ orderId, outcome: options.outcome ?? 'SUCCESS' });
      const stored = await repos.idempotency.find(ctx.tenantId, ctx.actorId, operation, options.idempotencyKey);
      const decision = classifyIdempotency(
        stored
          ? {
              key: stored.key,
              requestHash: stored.requestHash,
              state: stored.state,
              ...(stored.responseRef ? { responseRef: stored.responseRef } : {}),
            }
          : null,
        requestHash,
      );
      if (decision.kind === 'CONFLICT') throw idempotencyConflictError();
      if (decision.kind === 'IN_PROGRESS') throw idempotencyInProgressError();
      if (decision.kind === 'REPLAY') {
        const payment = await repos.payments.findById(ctx.tenantId, decision.responseRef);
        if (!payment) throw notFound('Payment not found');
        return { payment, replayed: true };
      }
      const created = await repos.idempotency.create({
        tenantId: ctx.tenantId,
        actorId: ctx.actorId,
        operation,
        key: options.idempotencyKey,
        requestHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      idempotencyId = created.id;
    }

    // Only after the idempotency decision: a replay must return the original result even
    // though the order has since moved on to PAID.
    const order = await this.orders.get(repos, ctx, orderId);
    if (order.state !== 'PENDING_PAYMENT') throw conflict('This order is not awaiting payment');
    if (order.expiresAt.getTime() <= Date.now()) throw conflict('This order has expired');

    const existingActive = await repos.payments.findActiveByOrder(ctx.tenantId, order.id);
    if (existingActive) throw conflict('This order already has an active payment attempt');

    const attemptNo = (await repos.payments.listByOrder(ctx.tenantId, order.id)).length + 1;
    const attemptId = `${order.id}:${attemptNo}`;
    const result = await this.provider.createPayment({
      tenantId: ctx.tenantId,
      orderId: order.id,
      attemptId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      idempotencyKey: options.idempotencyKey ?? attemptId,
      ...(options.outcome ? { outcome: options.outcome } : {}),
    });

    const payment = await repos.payments.create({
      tenantId: ctx.tenantId,
      orderId: order.id,
      provider: this.provider.name,
      providerAccount: this.provider.account,
      externalId: result.externalId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      // PENDING means the provider accepted the attempt and is waiting on the payer (a Stripe
      // intent that needs confirmation, for example); UNKNOWN means we lost the answer and must
      // reconcile. They are different states, so they are recorded differently.
      status:
        result.status === 'CAPTURED'
          ? 'CAPTURED'
          : result.status === 'FAILED'
            ? 'FAILED'
            : result.status === 'PENDING'
              ? 'PENDING'
              : 'UNKNOWN',
      attemptNo,
      failureCode: result.failureCode ?? null,
    });

    if (result.status === 'CAPTURED') {
      await this.markCaptured(repos, ctx, payment, order.totalMinor, order.currency);
    }
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'payment.create',
      entityType: 'payment',
      entityId: payment.id,
      requestId: ctx.requestId,
      metadata: { orderId: order.id, provider: this.provider.name, status: payment.status },
    });
    if (idempotencyId) await repos.idempotency.complete(idempotencyId, payment.id);
    return { payment, replayed: false };
  }

  listPayments(repos: Repositories, ctx: TenantContext, orderId: string): Promise<PaymentRecord[]> {
    return repos.payments.listByOrder(ctx.tenantId, orderId);
  }

  async refund(
    repos: Repositories,
    ctx: TenantContext,
    paymentId: string,
    amountMinorRaw: string,
    options: { reason?: string; idempotencyKey?: string } = {},
  ): Promise<RefundRecord> {
    assertCan(ctx.role, 'refunds.write');
    const payment = await repos.payments.findById(ctx.tenantId, paymentId);
    if (!payment) throw notFound('Payment not found');
    if (payment.status !== 'CAPTURED') throw conflict('Only a captured payment can be refunded');
    const amountMinor = toMinor(amountMinorRaw);
    const existing = await repos.refunds.listByPayment(ctx.tenantId, payment.id);
    assertRefundWithinCaptured(
      { capturedMinor: payment.amountMinor, refunds: existing.map((refund) => ({ amountMinor: refund.amountMinor, status: refund.status })) },
      amountMinor,
    );
    if (!payment.externalId) throw conflict('Payment has no provider reference');

    const result = await this.provider.refund({
      externalId: this.refundReference(payment),
      amountMinor,
      currency: payment.currency,
      idempotencyKey: options.idempotencyKey ?? `${payment.id}:${amountMinor.toString()}`,
    });
    const refund = await repos.refunds.create({
      tenantId: ctx.tenantId,
      paymentId: payment.id,
      externalId: result.externalId,
      amountMinor,
      currency: payment.currency,
      status: result.status,
      reason: options.reason ?? null,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'payment.refund',
      entityType: 'refund',
      entityId: refund.id,
      requestId: ctx.requestId,
      metadata: { paymentId: payment.id, amountMinor: amountMinor.toString(), status: refund.status },
    });

    const order = await repos.orders.findById(ctx.tenantId, payment.orderId);
    if (order && (order.state === 'PAID' || order.state === 'PROCESSING')) {
      const all = await repos.refunds.listByPayment(ctx.tenantId, payment.id);
      const committed = all
        .filter((item) => item.status === 'SUCCEEDED' || item.status === 'PENDING')
        .reduce((total, item) => total + item.amountMinor, 0n);
      if (result.status === 'SUCCEEDED' && committed >= payment.amountMinor) {
        // A fully refunded paid order is cancelled through the refund workflow, which
        // releases its stock exactly once.
        await this.orders.transition(repos, ctx, order.id, 'CANCELLED', { viaRefundWorkflow: true });
      }
    }
    return refund;
  }

  remainingRefundable(repos: Repositories, ctx: TenantContext, paymentId: string): Promise<bigint> {
    return repos.payments.findById(ctx.tenantId, paymentId).then(async (payment) => {
      if (!payment) throw notFound('Payment not found');
      const refunds = await repos.refunds.listByPayment(ctx.tenantId, payment.id);
      return remainingRefundableMinor({
        capturedMinor: payment.amountMinor,
        refunds: refunds.map((refund) => ({ amountMinor: refund.amountMinor, status: refund.status })),
      });
    });
  }

  /**
   * Raw-body webhook: verify the signature, persist the event durably before doing any
   * work, then reconcile. A duplicate delivery returns 200 without a second effect.
   */
  async handleWebhook(
    repos: Repositories,
    raw: Buffer,
    headers: Record<string, string | string[] | undefined>,
    requestId: string,
  ): Promise<{ duplicate: boolean; processed: boolean }> {
    const event = this.provider.verifyEvent(raw, headers);
    const stored = await repos.webhooks.record({
      tenantId: null,
      provider: this.provider.name,
      providerAccount: event.providerAccount,
      eventId: event.eventId,
      eventType: event.type,
      payload: { id: event.eventId, type: event.type, externalId: event.externalId },
      signatureValid: true,
    });
    if (stored.duplicate) return { duplicate: true, processed: true };

    await repos.webhooks.markProcessing(stored.record.id);
    try {
      await this.reconcile(repos, event, requestId);
      await repos.webhooks.markProcessed(stored.record.id);
      return { duplicate: false, processed: true };
    } catch (error) {
      await repos.webhooks.markFailed(stored.record.id, error instanceof Error ? error.message : 'unknown error');
      throw error;
    }
  }

  /**
   * What to hand the provider for a refund. A provider that gave us its own transaction id gets
   * that back (Paymob); one that did not keeps the reference we created (Stripe's payment intent).
   */
  private refundReference(payment: PaymentRecord): string {
    if (payment.providerTransactionId) return `txn:${payment.providerTransactionId}`;
    if (!payment.externalId) throw conflict('Payment has no provider reference');
    return payment.externalId;
  }

  private async reconcile(repos: Repositories, event: VerifiedEvent, requestId: string): Promise<void> {
    if (event.providerAccount !== this.provider.account) {
      throw validationFailed('Webhook belongs to a different provider account');
    }
    const payment = await repos.payments.findByExternalId(this.provider.name, event.providerAccount, event.externalId);
    if (!payment) {
      // Out-of-order delivery: the provider knows about a payment we have not recorded yet.
      // Nothing to apply; the authoritative state comes from getStatus when the attempt exists.
      return;
    }
    if (event.providerTransactionId && event.providerTransactionId !== payment.providerTransactionId) {
      // Paymob refunds are addressed by transaction id, which only exists after the customer
      // pays. Recording it here is what lets a refund work later, from any process.
      await repos.payments.update(payment.tenantId, payment.id, {
        providerTransactionId: event.providerTransactionId,
      });
    }
    if (event.type === 'payment.captured') {
      if (event.amountMinor !== undefined && event.amountMinor !== payment.amountMinor) {
        throw validationFailed('Webhook amount does not match the payment attempt');
      }
      if (event.currency !== undefined && event.currency !== payment.currency) {
        throw validationFailed('Webhook currency does not match the payment attempt');
      }
      const ctx: TenantContext = {
        tenantId: payment.tenantId,
        tenantCurrency: payment.currency,
        actorId: payment.tenantId,
        role: 'OWNER',
        requestId,
      };
      if (payment.status === 'CAPTURED') {
        const order = await repos.orders.findById(payment.tenantId, payment.orderId);
        if (order && order.state === 'PENDING_PAYMENT') {
          await this.orders.transition(repos, ctx, order.id, 'PAID', { verifiedCapture: true });
        }
        return;
      }
      await this.markCaptured(repos, ctx, payment, payment.amountMinor, payment.currency);
      return;
    }
    if (event.type === 'payment.failed') {
      if (payment.status === 'CAPTURED') return;
      await repos.payments.update(payment.tenantId, payment.id, { status: 'FAILED' });
      return;
    }
    // payment.refunded is informational for the mock; refund state is driven by our own
    // refund records, which already cap the amount.
  }

  private async markCaptured(
    repos: Repositories,
    ctx: TenantContext,
    payment: PaymentRecord,
    amountMinor: bigint,
    currency: string,
  ): Promise<void> {
    if (amountMinor !== payment.amountMinor || currency !== payment.currency) {
      throw validationFailed('Captured amount or currency does not match the payment attempt');
    }
    if (payment.status !== 'CAPTURED') {
      await repos.payments.update(payment.tenantId, payment.id, { status: 'CAPTURED' });
    }
    const order = await repos.orders.findById(payment.tenantId, payment.orderId);
    if (!order) throw notFound('Order not found');
    if (order.state === 'PENDING_PAYMENT') {
      await this.orders.transition(repos, ctx, order.id, 'PAID', { verifiedCapture: true });
      return;
    }
    if (order.state === 'CANCELLED' || order.state === 'EXPIRED') {
      // A late capture after the reservation was released must not silently fulfill:
      // refund idempotently and leave an exception trail for a manager (spec 06, AC-07).
      if (payment.externalId) {
        const refund = await this.provider.refund({
          externalId: this.refundReference(payment),
          amountMinor,
          currency,
          idempotencyKey: `late-capture:${payment.id}`,
        });
        const existing = await repos.refunds.listByPayment(payment.tenantId, payment.id);
        if (!existing.some((item) => item.externalId === refund.externalId)) {
          await repos.refunds.create({
            tenantId: payment.tenantId,
            paymentId: payment.id,
            externalId: refund.externalId,
            amountMinor,
            currency,
            status: refund.status,
            reason: 'late capture after reservation release',
          });
        }
      }
      await repos.outbox.append({
        tenantId: payment.tenantId,
        eventType: 'payment.late_capture',
        aggregateType: 'payment',
        aggregateId: payment.id,
        payload: { paymentId: payment.id, orderId: order.id, orderState: order.state },
      });
      await writeAudit(repos, {
        tenantId: payment.tenantId,
        actorId: null,
        action: 'payment.capture',
        entityType: 'payment',
        entityId: payment.id,
        requestId: ctx.requestId,
        metadata: { exception: 'late_capture', orderState: order.state },
      });
    }
  }
}
