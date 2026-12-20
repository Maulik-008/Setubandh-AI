import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql, type Database } from '@setubandh/db';
import {
  CHANNEL_CHECK_JOB,
  CHANNELS_HEALTH_CRON,
  CHANNELS_HEALTH_JOB,
  channelCheckJobSchema,
  MEDIA_DOWNLOAD_JOB,
  MEDIA_QUEUE,
  type MediaDownloadJob,
} from '@setubandh/shared';
import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { ChannelHealthService } from './channel-health.service';
import { PLATFORM_QUEUE } from './queue';

export { PLATFORM_QUEUE };

/**
 * Keeps monthly partitions prepared ahead of time: the audit logs (M1-12) and, since M1-15,
 * webhook_events. The job keeps its original name so the existing schedule is reused.
 */
export const AUDIT_PARTITIONS_JOB = 'platform.audit-partitions';
export const AUDIT_PARTITIONS_MONTHS_AHEAD = 3;
/** Daily at 02:17 UTC (off the hour so it does not pile up with other schedules). */
export const AUDIT_PARTITIONS_SCHEDULE = '17 2 * * *';

/**
 * Re-queues media downloads for attachments stuck in `pending` (M1-18): their job was never
 * queued (Valkey failed right after the commit) or ended without updating the row.
 */
export const MEDIA_SWEEP_JOB = 'platform.media-sweep';
export const MEDIA_SWEEP_SCHEDULE = '*/15 * * * *';
/** Only attachments older than this: a fresh one is normally being downloaded already. */
export const MEDIA_SWEEP_MIN_AGE_SECONDS = 10 * 60;
export const MEDIA_SWEEP_BATCH = 500;

@Processor(PLATFORM_QUEUE)
export class PlatformProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlatformProcessor.name);

  constructor(
    @InjectQueue(PLATFORM_QUEUE) private readonly queue: Queue,
    @InjectQueue(MEDIA_QUEUE) private readonly mediaQueue: Queue,
    @Inject(DATABASE) private readonly db: Database,
    private readonly health: ChannelHealthService,
  ) {
    super();
  }

  /** Register the daily schedule (idempotent across restarts and replicas) and run once now. */
  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      AUDIT_PARTITIONS_JOB,
      { pattern: AUDIT_PARTITIONS_SCHEDULE, tz: 'UTC' },
      { name: AUDIT_PARTITIONS_JOB },
    );
    await this.queue.upsertJobScheduler(
      MEDIA_SWEEP_JOB,
      { pattern: MEDIA_SWEEP_SCHEDULE, tz: 'UTC' },
      { name: MEDIA_SWEEP_JOB },
    );
    await this.queue.upsertJobScheduler(
      CHANNELS_HEALTH_JOB,
      { pattern: CHANNELS_HEALTH_CRON, tz: 'UTC' },
      { name: CHANNELS_HEALTH_JOB },
    );
    await this.queue.add(AUDIT_PARTITIONS_JOB, {}, { jobId: `${AUDIT_PARTITIONS_JOB}.boot` });
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case 'platform.ping':
        // Self-check: proves the worker is connected and consuming jobs.
        return { pong: true, at: new Date().toISOString() };
      case AUDIT_PARTITIONS_JOB: {
        const { rows } = await this.db.platform.execute<{ created: number }>(
          sql`SELECT app_ensure_monthly_partitions(${AUDIT_PARTITIONS_MONTHS_AHEAD}) AS created`,
        );
        const created = rows[0]?.created ?? 0;
        this.logger.log({ jobId: job.id, created }, 'Monthly partitions checked');
        return { created };
      }
      case MEDIA_SWEEP_JOB:
        return this.sweepMedia(job);
      case CHANNELS_HEALTH_JOB: {
        const queued = await this.health.fanOut();
        this.logger.log({ jobId: job.id, queued }, 'Channel checks queued');
        return { queued };
      }
      case CHANNEL_CHECK_JOB: {
        const parsed = channelCheckJobSchema.safeParse(job.data);
        if (!parsed.success) throw new UnrecoverableError('Invalid channel check job');
        return this.health.check(parsed.data.tenantId, parsed.data.channelId);
      }
      default:
        this.logger.warn({ jobId: job.id, jobName: job.name }, 'Unknown platform job');
        throw new Error(`Unknown job: ${job.name}`);
    }
  }

  /** Ids only cross workspaces here (rule 1): the download itself runs inside withTenant. */
  private async sweepMedia(job: Job): Promise<{ found: number; queued: number }> {
    const { rows } = await this.db.platform.execute<{ tenant_id: string; attachment_id: string }>(
      sql`SELECT tenant_id, attachment_id
          FROM app_stale_pending_attachments(${MEDIA_SWEEP_MIN_AGE_SECONDS}, ${MEDIA_SWEEP_BATCH})`,
    );
    let queued = 0;
    for (const row of rows) {
      const jobId = row.attachment_id;
      const existing = await this.mediaQueue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        // Waiting, delayed or running: it will finish the row itself.
        if (state !== 'completed' && state !== 'failed') continue;
        await existing.remove();
      }
      const data: MediaDownloadJob = { tenantId: row.tenant_id, attachmentId: row.attachment_id };
      await this.mediaQueue.add(MEDIA_DOWNLOAD_JOB, data, {
        jobId,
        attempts: 5,
        backoff: { type: 'exponential', delay: 2_000 },
      });
      queued += 1;
    }
    this.logger.log({ jobId: job.id, found: rows.length, queued }, 'Stale media re-queued');
    return { found: rows.length, queued };
  }
}
