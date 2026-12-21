import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { DATA_DELETION_JOB, type DataDeletionJob } from '@setubandh/shared';
import { Queue } from 'bullmq';

/** The worker's platform queue (`platform.*` jobs), as the API sees it. */
const PLATFORM_QUEUE = 'platform';

/** Where a stored data deletion request goes (M1-32): the worker deletes the person's data. */
export interface DataDeletionQueue {
  enqueue(requestId: string): Promise<void>;
}

export const DATA_DELETION_QUEUE = Symbol('DATA_DELETION_QUEUE');

/**
 * One `platform.data-deletion` job per request, retried with backoff. The job id is the request
 * id, so a repeated callback never queues it twice. Commands fail fast while Valkey is down, so
 * the callback answers 500 and Meta tries again.
 */
export class BullDataDeletionQueue implements DataDeletionQueue, OnApplicationShutdown {
  private readonly logger = new Logger(BullDataDeletionQueue.name);
  private queue: Queue | undefined;

  constructor(private readonly redisUrl: string) {}

  private get platformQueue(): Queue {
    if (!this.queue) {
      this.queue = new Queue(PLATFORM_QUEUE, {
        connection: {
          url: this.redisUrl,
          connectionName: 'setubandh-api-platform',
          enableOfflineQueue: false,
        },
      });
      this.queue.on('error', (error) =>
        this.logger.warn({ err: error.message }, 'Platform queue connection error'),
      );
    }
    return this.queue;
  }

  async enqueue(requestId: string): Promise<void> {
    const data: DataDeletionJob = { requestId };
    await this.platformQueue.add(DATA_DELETION_JOB, data, {
      jobId: `deletion-${requestId}`,
      attempts: 8,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 7 * 24 * 3600 },
      removeOnFail: { age: 30 * 24 * 3600 },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close();
  }
}
