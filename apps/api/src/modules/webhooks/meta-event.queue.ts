import type { OnApplicationShutdown } from '@nestjs/common';
import {
  META_EVENT_JOB,
  META_EVENT_JOB_OPTIONS,
  META_QUEUE,
  type MetaEventJob,
} from '@setubandh/shared';
import { JobProducer } from '../../core/job-producer';

/** Where stored deliveries go: the `meta` queue, processed by the worker (M1-15, M1-18). */
export interface MetaEventQueue {
  enqueue(webhookEventId: string): Promise<void>;
}

export const META_EVENT_QUEUE = Symbol('META_EVENT_QUEUE');

/**
 * One `meta.event` job per stored delivery: 5 attempts with exponential backoff. The job id is
 * the event id, so the same event is never queued twice. While Valkey is unreachable it fails, so
 * the endpoint answers 500 and Meta retries the delivery; the worker's sweep covers the rest.
 */
export class BullMetaEventQueue implements MetaEventQueue, OnApplicationShutdown {
  private readonly meta: JobProducer;

  constructor(redisUrl: string) {
    this.meta = new JobProducer(META_QUEUE, redisUrl, 'setubandh-api-meta');
  }

  async enqueue(webhookEventId: string): Promise<void> {
    const data: MetaEventJob = { webhookEventId };
    await this.meta.add(META_EVENT_JOB, data, {
      ...META_EVENT_JOB_OPTIONS,
      jobId: webhookEventId,
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.meta.close();
  }
}
