import type { OnApplicationShutdown } from '@nestjs/common';
import { MESSAGE_SEND_JOB, OUTBOUND_QUEUE, type MessageSendJob } from '@setubandh/shared';
import { JobProducer } from '../../core/job-producer';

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
  private readonly outbound: JobProducer;

  constructor(redisUrl: string) {
    this.outbound = new JobProducer(OUTBOUND_QUEUE, redisUrl, 'setubandh-api-outbound');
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
    await this.outbound.close();
  }
}
