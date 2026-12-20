import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { META_EVENT_JOB, META_QUEUE, type MetaEventJob } from '@setubandh/shared';
import { Queue } from 'bullmq';

/** Admin lite replay (M1-30): queues stored Meta events for the worker again. */
export interface AdminReplayQueue {
  replay(webhookEventIds: readonly string[]): Promise<void>;
}

export const ADMIN_REPLAY_QUEUE = Symbol('ADMIN_REPLAY_QUEUE');

/**
 * One `meta.event` job per event with `replay: true`. The job id is fresh
 * (`replay-<event id>-<time>`; BullMQ refuses `:`), so it never collides with the ingress job, whose id is the event
 * id. The worker's processing is idempotent, so replaying twice stores nothing twice.
 */
export class BullAdminReplayQueue implements AdminReplayQueue, OnApplicationShutdown {
  private readonly logger = new Logger(BullAdminReplayQueue.name);
  private queue: Queue | undefined;

  constructor(private readonly redisUrl: string) {}

  private get metaQueue(): Queue {
    if (!this.queue) {
      this.queue = new Queue(META_QUEUE, {
        connection: {
          url: this.redisUrl,
          connectionName: 'setubandh-api-admin-replay',
          enableOfflineQueue: false,
        },
      });
      this.queue.on('error', (error) =>
        this.logger.warn({ err: error.message }, 'Replay queue connection error'),
      );
    }
    return this.queue;
  }

  async replay(webhookEventIds: readonly string[]): Promise<void> {
    const at = Date.now();
    await this.metaQueue.addBulk(
      webhookEventIds.map((webhookEventId) => {
        const data: MetaEventJob = { webhookEventId, replay: true };
        return {
          name: META_EVENT_JOB,
          data,
          opts: {
            jobId: `replay-${webhookEventId}-${at}`,
            attempts: 5,
            backoff: { type: 'exponential', delay: 2_000 },
            removeOnComplete: { age: 24 * 3600, count: 10_000 },
            removeOnFail: { age: 7 * 24 * 3600 },
          },
        };
      }),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close();
  }
}
