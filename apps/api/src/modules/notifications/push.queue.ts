import type { OnApplicationShutdown } from '@nestjs/common';
import {
  NOTIFICATIONS_PUSH_JOB,
  NOTIFICATIONS_QUEUE,
  type NotificationsPushJob,
} from '@setubandh/shared';
import { JobProducer } from '../../core/job-producer';

/** Browser pushes go to the `notifications` queue; the worker sends them (M1-29). */
export interface PushQueue {
  enqueue(job: NotificationsPushJob): Promise<void>;
}

export const PUSH_QUEUE_TOKEN = Symbol('PUSH_QUEUE');

/**
 * One `notifications.push` job per member and notification. A push is worth little late, so it
 * is retried briefly and never kept: finished and failed jobs are removed.
 */
export class BullPushQueue implements PushQueue, OnApplicationShutdown {
  private readonly notifications: JobProducer;

  constructor(redisUrl: string) {
    this.notifications = new JobProducer(
      NOTIFICATIONS_QUEUE,
      redisUrl,
      'setubandh-api-notifications',
    );
  }

  async enqueue(job: NotificationsPushJob): Promise<void> {
    await this.notifications.add(NOTIFICATIONS_PUSH_JOB, job, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.notifications.close();
  }
}
