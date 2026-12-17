import { notFound } from '@orderflow/domain';
import type { Store } from '@orderflow/db';
import type { Logger } from 'pino';
import type { QueuePublisher } from '../providers/queue';

export interface RelayOptions {
  readonly batchSize: number;
  readonly maxAttempts: number;
  readonly now?: () => Date;
}

export interface RelayResult {
  readonly claimed: number;
  readonly dispatched: number;
  readonly failed: number;
}

/**
 * Transactional outbox relay (spec 07): claims pending events with a short lease, publishes
 * a stable event id, marks dispatched after publish. A crash between commit and publish
 * leaves the row pending, so it is retried; a crash after publish produces a duplicate,
 * which the consumer deduplicates.
 */
export class OutboxRelay {
  constructor(
    private readonly store: Store,
    private readonly publisher: QueuePublisher,
    private readonly options: RelayOptions,
    private readonly logger: Logger,
  ) {}

  async drainOnce(): Promise<RelayResult> {
    const now = this.options.now?.() ?? new Date();
    // The relay drains every tenant's events, so it runs with the system RLS context.
    const claimed = await this.store.transaction(
      (repos) => repos.outbox.claimDue(now, this.options.batchSize),
      { system: true },
    );
    let dispatched = 0;
    let failed = 0;
    for (const event of claimed) {
      try {
        await this.publisher.publish({
          eventId: event.id,
          tenantId: event.tenantId,
          type: event.eventType,
          payload: event.payload,
        });
        await this.store.transaction((repos) => repos.outbox.markDispatched(event.id), { system: true });
        dispatched += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : 'publish failed';
        const backoffMs = Math.min(60_000, 1_000 * 2 ** Math.min(event.attempts, 6));
        await this.store.transaction(
          (repos) => repos.outbox.markFailed(event.id, message, new Date(now.getTime() + backoffMs)),
          { system: true },
        );
        this.logger.warn({ err: error, eventId: event.id, attempts: event.attempts }, 'outbox publish failed');
      }
    }
    return { claimed: claimed.length, dispatched, failed };
  }

  async requireEvent(id: string) {
    const event = await this.store.transaction((repos) => repos.outbox.findById(id), { system: true });
    if (!event) throw notFound('Outbox event not found');
    return event;
  }
}
