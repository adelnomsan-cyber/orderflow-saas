/**
 * The queue boundary. The relay publishes a stable event id; a consumer deduplicates in
 * the database, because at-least-once delivery is the only honest promise here.
 */
import { Queue } from 'bullmq';

export interface QueueMessage {
  readonly eventId: string;
  readonly tenantId: string;
  readonly type: string;
  readonly payload: unknown;
}

export interface QueuePublisher {
  publish(message: QueueMessage): Promise<void>;
  close(): Promise<void>;
}

/** In-memory publisher used by tests and the no-Redis demo. */
export class InMemoryQueue implements QueuePublisher {
  readonly messages: QueueMessage[] = [];

  async publish(message: QueueMessage): Promise<void> {
    this.messages.push(message);
  }

  async close(): Promise<void> {
    return undefined;
  }
}

/** BullMQ publisher for deployment: one queue, job id = outbox event id. */
export class BullQueue implements QueuePublisher {
  private readonly queue: Queue;

  constructor(queueName: string, redisUrl: string) {
    this.queue = new Queue(queueName, {
      connection: { url: redisUrl },
      defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 }, removeOnComplete: 1_000 },
    });
  }

  async publish(message: QueueMessage): Promise<void> {
    await this.queue.add(message.type, message, { jobId: message.eventId });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
