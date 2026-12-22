import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { inArray, sql, tenants, type Database } from '@setubandh/db';
import {
  CHANNEL_CHECK_JOB,
  DATA_DELETION_JOB,
  dataDeletionJobSchema,
  RETENTION_CRON,
  RETENTION_FANOUT_JOB,
  RETENTION_TENANT_JOB,
  retentionTenantJobSchema,
  CHANNELS_HEALTH_CRON,
  CHANNELS_HEALTH_JOB,
  channelCheckJobSchema,
  HOME_METRICS_CRON,
  HOME_METRICS_FANOUT_JOB,
  HOME_METRICS_JOB,
  homeMetricsJobSchema,
  type HomeMetricsJob,
  MEDIA_DOWNLOAD_JOB,
  MEDIA_QUEUE,
  type MediaDownloadJob,
  OUTBOUND_SWEEP_CRON,
  OUTBOUND_SWEEP_JOB,
  WEBHOOKS_SWEEP_CRON,
  WEBHOOKS_SWEEP_JOB,
} from '@setubandh/shared';
import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { HomeMetricsService } from '../metrics';
import { ChannelHealthService } from './channel-health.service';
import { DataDeletionService } from './data-deletion.service';
import { RecoveryService } from './recovery.service';
import { RetentionService } from './retention.service';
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

/** Workspaces whose Home numbers are kept fresh (M1-28): every status that can still sign in. */
export const HOME_METRICS_STATUSES = ['trialing', 'active', 'past_due'] as const;
const HOME_METRICS_BUCKET_MS = 5 * 60_000;

@Processor(PLATFORM_QUEUE)
export class PlatformProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlatformProcessor.name);

  constructor(
    @InjectQueue(PLATFORM_QUEUE) private readonly queue: Queue,
    @InjectQueue(MEDIA_QUEUE) private readonly mediaQueue: Queue,
    @Inject(DATABASE) private readonly db: Database,
    private readonly health: ChannelHealthService,
    private readonly homeMetrics: HomeMetricsService,
    private readonly dataDeletion: DataDeletionService,
    private readonly retention: RetentionService,
    private readonly recovery: RecoveryService,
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
    await this.queue.upsertJobScheduler(
      HOME_METRICS_FANOUT_JOB,
      { pattern: HOME_METRICS_CRON, tz: 'UTC' },
      { name: HOME_METRICS_FANOUT_JOB },
    );
    await this.queue.upsertJobScheduler(
      RETENTION_FANOUT_JOB,
      { pattern: RETENTION_CRON, tz: 'UTC' },
      { name: RETENTION_FANOUT_JOB },
    );
    await this.queue.upsertJobScheduler(
      WEBHOOKS_SWEEP_JOB,
      { pattern: WEBHOOKS_SWEEP_CRON, tz: 'UTC' },
      { name: WEBHOOKS_SWEEP_JOB },
    );
    await this.queue.upsertJobScheduler(
      OUTBOUND_SWEEP_JOB,
      { pattern: OUTBOUND_SWEEP_CRON, tz: 'UTC' },
      { name: OUTBOUND_SWEEP_JOB },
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
      case HOME_METRICS_FANOUT_JOB: {
        const queued = await this.queueHomeMetrics();
        this.logger.log({ jobId: job.id, queued }, 'Home metrics queued');
        return { queued };
      }
      case HOME_METRICS_JOB: {
        const parsed = homeMetricsJobSchema.safeParse(job.data);
        if (!parsed.success) throw new UnrecoverableError('Invalid home metrics job');
        await this.homeMetrics.compute(parsed.data.tenantId, parsed.data.timezone);
        return { ok: true };
      }
      case DATA_DELETION_JOB: {
        const parsed = dataDeletionJobSchema.safeParse(job.data);
        if (!parsed.success) throw new UnrecoverableError('Invalid data deletion job');
        return this.dataDeletion.process(parsed.data.requestId);
      }
      case RETENTION_FANOUT_JOB: {
        const queued = await this.retention.fanOut();
        // Raw deliveries go after 30 days whatever the plan's message history is.
        const webhooksDeleted = await this.recovery.deleteOldWebhooks();
        this.logger.log({ jobId: job.id, queued, webhooksDeleted }, 'Retention queued');
        return { queued, webhooksDeleted };
      }
      case WEBHOOKS_SWEEP_JOB:
        return this.recovery.sweepWebhooks();
      case OUTBOUND_SWEEP_JOB:
        return this.recovery.sweepOutbound();
      case RETENTION_TENANT_JOB: {
        const parsed = retentionTenantJobSchema.safeParse(job.data);
        if (!parsed.success) throw new UnrecoverableError('Invalid retention job');
        return this.retention.run(parsed.data.tenantId);
      }
      default:
        this.logger.warn({ jobId: job.id, jobName: job.name }, 'Unknown platform job');
        throw new Error(`Unknown job: ${job.name}`);
    }
  }

  /**
   * One `metrics.home` job per live workspace. Only ids and time zones cross workspaces here; the
   * counts run inside withTenant. The job id carries the 5-minute bucket, so a repeat is a no-op.
   */
  async queueHomeMetrics(now = new Date()): Promise<number> {
    const rows = await this.db.platform
      .select({ id: tenants.id, timezone: tenants.timezone })
      .from(tenants)
      .where(inArray(tenants.status, [...HOME_METRICS_STATUSES]));
    const bucket = Math.floor(now.getTime() / HOME_METRICS_BUCKET_MS);
    for (const row of rows) {
      const data: HomeMetricsJob = { tenantId: row.id, timezone: row.timezone };
      await this.queue.add(HOME_METRICS_JOB, data, {
        jobId: `home-${row.id}-${bucket}`,
        attempts: 2,
        backoff: { type: 'fixed', delay: 30_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: { age: 86_400 },
      });
    }
    return rows.length;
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
