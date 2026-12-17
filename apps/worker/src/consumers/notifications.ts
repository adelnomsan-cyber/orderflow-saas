import type { Repositories, Store } from '@orderflow/db';
import type { Logger } from 'pino';
import type { MailMessage, Mailer } from '../../../api/src/core/mailer';
import type { QueueMessage } from '../providers/queue';

/**
 * Notification consumer: every domain event that should reach a human becomes one
 * notification row per recipient/channel (unique in the database), then an email. A repeat
 * delivery of the same event id is a no-op.
 */
export class NotificationConsumer {
  constructor(
    private readonly store: Store,
    private readonly mailer: Mailer,
    private readonly logger: Logger,
  ) {}

  async handle(message: QueueMessage): Promise<'sent' | 'skipped'> {
    if (!message.type.startsWith('order.') && !message.type.startsWith('payment.')) return 'skipped';
    const result = await this.store.transaction(async (repos: Repositories) => {
      const memberships = await repos.memberships.listByTenant(message.tenantId);
      const recipients = memberships.filter(
        (membership) => membership.status === 'ACTIVE' && (membership.role === 'OWNER' || membership.role === 'MANAGER'),
      );
      let created = 0;
      for (const recipient of recipients) {
        const notification = await repos.notifications.create({
          tenantId: message.tenantId,
          recipientId: recipient.userId,
          eventId: message.eventId,
          channel: 'email',
        });
        if (notification.duplicate) continue;
        const user = await repos.users.findById(recipient.userId);
        if (!user) continue;
        const mail: MailMessage = {
          to: user.email,
          subject: `OrderFlow: ${message.type}`,
          text: `Event ${message.eventId} (${message.type}) for organization ${message.tenantId}.`,
        };
        await this.mailer.send(mail);
        await repos.notifications.markSent(notification.record.id);
        created += 1;
      }
      return created;
    }, { tenantId: message.tenantId });
    if (result === 0) {
      this.logger.debug({ eventId: message.eventId }, 'no notification needed');
      return 'skipped';
    }
    return 'sent';
  }
}
