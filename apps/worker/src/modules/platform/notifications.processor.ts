import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import {
  NOTIFICATIONS_INBOUND_JOB,
  NOTIFICATIONS_PUSH_JOB,
  NOTIFICATIONS_QUEUE,
  notificationsInboundJobSchema,
  notificationsPushJobSchema,
} from '@setubandh/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import {
  WorkerNotificationsService,
  type InboundNotificationOutcome,
} from './notifications.service';
import { PushService, type PushOutcome } from './push.service';

/** The `notifications` queue (M1-29): who hears about a customer message, and browser pushes. */
@Processor(NOTIFICATIONS_QUEUE, { concurrency: 10 })
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly notifications: WorkerNotificationsService,
    private readonly push: PushService,
  ) {
    super();
  }

  async process(job: Job): Promise<InboundNotificationOutcome | PushOutcome> {
    if (job.name === NOTIFICATIONS_INBOUND_JOB) {
      const parsed = notificationsInboundJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid notifications.inbound job');
      const outcome = await this.notifications.onInbound(parsed.data);
      this.logger.log(
        {
          jobId: job.id,
          tenantId: parsed.data.tenantId,
          conversationId: parsed.data.conversationId,
          ...outcome,
        },
        'Inbound message notifications',
      );
      return outcome;
    }
    if (job.name === NOTIFICATIONS_PUSH_JOB) {
      const parsed = notificationsPushJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid notifications.push job');
      return this.push.send(parsed.data);
    }
    throw new UnrecoverableError(`Unknown job ${job.name}`);
  }
}
