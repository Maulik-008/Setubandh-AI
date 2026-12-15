import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { META_EVENT_JOB, META_QUEUE, type MetaEventJob } from '@setubandh/shared';
import { Queue } from 'bullmq';

/** Where stored deliveries go: the `meta` queue, processed by the worker (M1-15, M1-18). */
export interface MetaEventQueue {
  enqueue(webhookEventId: string): Promise<void>;
}

export const META_EVENT_QUEUE = Symbol('META_EVENT_QUEUE');

/**
 * One `meta.event` job per stored delivery: 5 attempts with exponential backoff. The job id is
 * the event id, so the same event is never queued twice. Commands fail fast while Valkey is
 * unreachable (no offline queue), so the endpoint answers 500 and Meta retries the delivery.
 */
export class BullMetaEventQueue implements MetaEventQueue, OnApplicationShutdown {
  private readonly logger = new Logger(BullMetaEventQueue.name);
  private queue: Queue | undefined;

  constructor(private readonly redisUrl: string) {}

  /** Connects on first use, so an API that receives no webhook never opens this connection. */
  private get metaQueue(): Queue {
    if (!this.queue) {
      this.queue = new Queue(META_QUEUE, {
        connection: {
          url: this.redisUrl,
          connectionName: 'setubandh-api-meta',
          enableOfflineQueue: false,
        },
      });
      this.queue.on('error', (error) =>
        this.logger.warn({ err: error.message }, 'Meta queue connection error'),
      );
    }
    return this.queue;
  }

  async enqueue(webhookEventId: string): Promise<void> {
    const data: MetaEventJob = { webhookEventId };
    await this.metaQueue.add(META_EVENT_JOB, data, {
      jobId: webhookEventId,
      attempts: 5,
      backoff: { type: 'exponential', delay: 2_000 },
      removeOnComplete: { age: 24 * 3600, count: 10_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close();
  }
}
