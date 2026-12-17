import { createMemoryStore } from '@orderflow/db';
import { pino } from 'pino';
import { loadWorkerConfig } from './config';
import { OutboxRelay } from './outbox/relay';
import { BullQueue, InMemoryQueue, type QueuePublisher } from './providers/queue';
import { expireDueReservations } from './reservations/expiry';
import { NotificationConsumer } from './consumers/notifications';
import { LogMailer } from '../../api/src/core/mailer';
import { createLogger } from '../../api/src/core/logger';

/**
 * Worker entry point: one loop that drains the outbox, delivers notifications and expires
 * due reservations, with graceful shutdown. Redis/BullMQ is selected when REDIS_QUEUE_URL
 * is configured; otherwise an in-process queue is used so the demo runs without Redis.
 */
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = pino({ level: config.LOG_LEVEL, base: { service: 'orderflow-worker' } });
  const store = createMemoryStore();
  const publisher: QueuePublisher = config.REDIS_QUEUE_URL
    ? new BullQueue('orderflow-events', config.REDIS_QUEUE_URL)
    : new InMemoryQueue();
  const relay = new OutboxRelay(store, publisher, { batchSize: config.WORKER_BATCH_SIZE, maxAttempts: config.OUTBOX_MAX_ATTEMPTS }, logger);
  const consumer = new NotificationConsumer(store, new LogMailer(createLogger(config.LOG_LEVEL)), logger);

  let running = true;
  const stop = () => {
    running = false;
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  while (running) {
    const result = await relay.drainOnce();
    if (result.dispatched > 0 && publisher instanceof InMemoryQueue) {
      for (const message of publisher.messages.splice(0)) await consumer.handle(message);
    }
    await expireDueReservations(store, logger, { limit: config.WORKER_BATCH_SIZE });
    if (result.claimed === 0) {
      await new Promise((resolve) => setTimeout(resolve, config.WORKER_POLL_INTERVAL_MS));
    }
  }

  await publisher.close();
  logger.info('worker stopped');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
