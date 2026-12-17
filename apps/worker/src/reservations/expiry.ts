import {
  decideReservationExpiry,
  movementForRelease,
  releaseStock,
  type PaymentSafety,
} from '@orderflow/domain';
import type { Repositories, Store } from '@orderflow/db';
import type { Logger } from 'pino';

export interface ExpiryResult {
  readonly scanned: number;
  readonly released: number;
  readonly held: number;
  readonly exceptions: number;
}

const safetyOf = (statuses: readonly string[]): PaymentSafety => {
  if (statuses.length === 0) return 'DEFINITELY_UNPAID';
  if (statuses.includes('CAPTURED')) return 'CAPTURED';
  if (statuses.includes('PENDING') || statuses.includes('REQUIRES_ACTION')) return 'IN_FLIGHT';
  if (statuses.includes('UNKNOWN')) return 'UNKNOWN';
  return 'DEFINITELY_UNPAID';
};

/**
 * Reservation expiry scan (spec 06, AC-07). Each due reservation is decided in the domain,
 * then the order is re-read inside a transaction and the release happens exactly once.
 */
export async function expireDueReservations(
  store: Store,
  logger: Logger,
  options: { limit: number; now?: () => Date },
): Promise<ExpiryResult> {
  const now = options.now?.() ?? new Date();
  const due = await store.transaction((repos) => repos.reservations.listDue(now, options.limit), { system: true });
  let released = 0;
  let held = 0;
  let exceptions = 0;

  for (const reservation of due) {
    const outcome = await store.transaction(async (repos: Repositories) => {
      const order = await repos.orders.findById(reservation.tenantId, reservation.orderId);
      if (!order) return 'HOLD' as const;
      const payments = await repos.payments.listByOrder(reservation.tenantId, order.id);
      const decision = decideReservationExpiry({
        state: order.state,
        expiresAt: reservation.expiresAt,
        now,
        paymentSafety: safetyOf(payments.map((payment) => payment.status)),
        reservationState: reservation.state,
      });
      if (decision.action === 'HOLD') return 'HOLD' as const;
      if (decision.action === 'EXCEPTION') {
        await repos.outbox.append({
          tenantId: reservation.tenantId,
          eventType: 'reservation.late_capture',
          aggregateType: 'order',
          aggregateId: order.id,
          payload: { orderId: order.id, reason: decision.reason },
        });
        return 'EXCEPTION' as const;
      }
      const [row] = await repos.inventory.findRows(reservation.tenantId, [
        { warehouseId: reservation.warehouseId, productId: reservation.productId },
      ]);
      if (row) {
        await repos.inventory.save(releaseStock(row, reservation.quantity));
        const movement = movementForRelease(reservation.quantity, 'reservation expired');
        await repos.movements.append({
          tenantId: reservation.tenantId,
          productId: reservation.productId,
          warehouseId: reservation.warehouseId,
          type: movement.type,
          onHandDelta: movement.onHandDelta,
          reservedDelta: movement.reservedDelta,
          reason: movement.reason,
          actorId: null,
          orderId: order.id,
          requestId: null,
        });
      }
      await repos.reservations.update(reservation.id, { state: 'RELEASED', closedAt: now });
      await repos.orders.update(reservation.tenantId, order.id, {
        state: 'EXPIRED',
        version: order.version + 1,
        closedAt: now,
      });
      await repos.outbox.append({
        tenantId: reservation.tenantId,
        eventType: 'order.expired',
        aggregateType: 'order',
        aggregateId: order.id,
        payload: { orderId: order.id },
      });
      return 'RELEASE' as const;
    }, { tenantId: reservation.tenantId });

    if (outcome === 'RELEASE') released += 1;
    else if (outcome === 'EXCEPTION') exceptions += 1;
    else held += 1;
  }

  if (released > 0 || exceptions > 0) {
    logger.info({ scanned: due.length, released, held, exceptions }, 'reservation expiry scan');
  }
  return { scanned: due.length, released, held, exceptions };
}
