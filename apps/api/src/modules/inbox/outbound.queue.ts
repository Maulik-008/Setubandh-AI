import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { MESSAGE_SEND_JOB, OUTBOUND_QUEUE, type MessageSendJob } from '@setubandh/shared';
import { Queue } from 'bullmq';

/** Where stored outbound messages go: the `outbound` queue, sent by the worker (M1-21). */
export interface OutboundQueue {
  enqueue(job: MessageSendJob): Promise<void>;
}

export const OUTBOUND_QUEUE_TOKEN = Symbol('OUTBOUND_QUEUE');

/**
 * One `message.send` job per send or retry. The job id is the message id and finished jobs are
 * removed, so a retry can queue the same id again while a duplicate in flight is dropped. The
 * worker records the outcome on the message, so failed jobs are not kept either.
 */
export class BullOutboundQueue implements OutboundQueue, OnApplicationShutdown {
  private readonly logger = new Logger(BullOutboundQueue.name);
  private queue: Queue | undefined;

  constructor(private readonly redisUrl: string) {}

  private get outbound(): Queue {
    if (!this.queue) {
      this.queue = new Queue(OUTBOUND_QUEUE, {
        connection: {
          url: this.redisUrl,
          connectionName: 'setubandh-api-outbound',
          enableOfflineQueue: false,
        },
      });
      this.queue.on('error', (error) =>
        this.logger.warn({ err: error.message }, 'Outbound queue connection error'),
      );
    }
    return this.queue;
  }

  async enqueue(job: MessageSendJob): Promise<void> {
    await this.outbound.add(MESSAGE_SEND_JOB, job, {
      jobId: job.messageId,
      attempts: 5,
      backoff: { type: 'exponential', delay: 2_000 },
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close();
  }
}
