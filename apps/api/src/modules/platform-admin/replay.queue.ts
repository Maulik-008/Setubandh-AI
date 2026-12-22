import type { OnApplicationShutdown } from '@nestjs/common';
import { META_EVENT_JOB, META_QUEUE, type MetaEventJob } from '@setubandh/shared';
import { JobProducer } from '../../core/job-producer';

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
  private readonly meta: JobProducer;

  constructor(redisUrl: string) {
    this.meta = new JobProducer(META_QUEUE, redisUrl, 'setubandh-api-admin-replay');
  }

  async replay(webhookEventIds: readonly string[]): Promise<void> {
    const at = Date.now();
    await this.meta.addBulk(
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
    await this.meta.close();
  }
}
