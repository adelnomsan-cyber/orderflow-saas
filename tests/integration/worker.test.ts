import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { OutboxRelay } from '../../apps/worker/src/outbox/relay';
import { InMemoryQueue, type QueuePublisher } from '../../apps/worker/src/providers/queue';
import { expireDueReservations } from '../../apps/worker/src/reservations/expiry';
import { NotificationConsumer } from '../../apps/worker/src/consumers/notifications';
import { LogMailer } from '../../apps/api/src/core/mailer';
import { createAccount, createCustomer, createHarness, createOrder, createProduct, receiveStock } from '../support/test-app';

const silent = pino({ level: 'silent' });

class ExplodingQueue implements QueuePublisher {
  async publish(): Promise<void> {
    throw new Error('queue unavailable');
  }
  async close(): Promise<void> {
    return undefined;
  }
}

describe('outbox relay and reservation expiry (AC-10, AC-07)', () => {
  it('dispatches pending outbox events once and deduplicates notifications', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'outbox@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'OB-1', name: 'Widget', priceMinor: '1000' });
    await receiveStock(harness, owner, productId, 5);
    const created = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    expect(created.status).toBe(201);

    const queue = new InMemoryQueue();
    const relay = new OutboxRelay(harness.store, queue, { batchSize: 10, maxAttempts: 5 }, silent);
    const first = await relay.drainOnce();
    expect(first.dispatched).toBeGreaterThanOrEqual(1);
    expect(queue.messages.map((message) => message.type)).toContain('order.created');

    // The lease is taken, so a second drain does not re-claim the same rows immediately.
    const second = await relay.drainOnce();
    expect(second.claimed).toBe(0);

    const consumer = new NotificationConsumer(harness.store, new LogMailer(silent), silent);
    const message = queue.messages[0]!;
    expect(await consumer.handle(message)).toBe('sent');
    // A redelivery of the same event id must not notify twice.
    expect(await consumer.handle(message)).toBe('skipped');

    const notifications = [...(await harness.store.snapshot()).notifications.values()];
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.state).toBe('SENT');
  });

  it('backs off and keeps the event pending when publishing fails (AC-10)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'backoff@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'OB-2', name: 'Widget', priceMinor: '1000' });
    await receiveStock(harness, owner, productId, 5);
    const created = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    expect(created.status).toBe(201);

    const relay = new OutboxRelay(harness.store, new ExplodingQueue(), { batchSize: 10, maxAttempts: 5 }, silent);
    const result = await relay.drainOnce();
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const events = [...(await harness.store.snapshot()).outbox.values()];
    const orderCreated = events.find((event) => event.eventType === 'order.created');
    expect(orderCreated?.status).toBe('PENDING');
    expect(orderCreated?.attempts).toBe(1);
    expect(orderCreated?.lastError).toBe('queue unavailable');
    expect(orderCreated!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('expires a due reservation, releases stock and closes the order (AC-07)', async () => {
    const harness = createHarness({ RESERVATION_TTL_SECONDS: '60' });
    const owner = await createAccount(harness, 'expiry@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'EX-1', name: 'Widget', priceMinor: '1000' });
    await receiveStock(harness, owner, productId, 3);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 2 }] });
    expect(order.status).toBe(201);

    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const result = await expireDueReservations(harness.store, silent, { limit: 10, now: () => later });
    expect(result.released).toBe(1);

    const after = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(after.body.state).toBe('EXPIRED');

    const stock = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(stock.body.items[0]).toMatchObject({ onHand: 3, reserved: 0 });

    // A second scan finds nothing left to do.
    const again = await expireDueReservations(harness.store, silent, { limit: 10, now: () => later });
    expect(again.released).toBe(0);
  });

  it('holds a reservation while a payment is still unknown (AC-07)', async () => {
    const harness = createHarness({ RESERVATION_TTL_SECONDS: '60' });
    const owner = await createAccount(harness, 'hold@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'EX-2', name: 'Widget', priceMinor: '1000' });
    await receiveStock(harness, owner, productId, 3);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${order.body.id}/payments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ outcome: 'TIMEOUT' })
      .expect(201);

    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const result = await expireDueReservations(harness.store, silent, { limit: 10, now: () => later });
    expect(result.released).toBe(0);
    expect(result.held).toBe(1);

    const stock = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(stock.body.items[0].reserved).toBe(1);
  });
});
