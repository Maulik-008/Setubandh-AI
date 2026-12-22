import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, messages, sql, type Database } from '@setubandh/db';
import {
  META_EVENT_JOB,
  META_EVENT_JOB_OPTIONS,
  META_QUEUE,
  OUTBOUND_QUEUE,
  type MetaEventJob,
} from '@setubandh/shared';
import type { Job, Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { AppEvents } from '../../core/events';

/** Normal processing takes seconds, so anything older than this lost its job. */
export const WEBHOOKS_SWEEP_MIN_AGE_SECONDS = 5 * 60;
/** An event that failed all its attempts is tried again this often, for a day. */
export const WEBHOOKS_SWEEP_FAILED_EVERY_MS = 30 * 60_000;
export const WEBHOOKS_SWEEP_MAX_AGE_SECONDS = 24 * 3600;
export const WEBHOOKS_SWEEP_BATCH = 500;

/** Longer than a send's five attempts together (about half a minute). */
export const OUTBOUND_SWEEP_MIN_AGE_SECONDS = 10 * 60;
export const OUTBOUND_SWEEP_BATCH = 500;

/** Raw Meta deliveries hold customers' messages; the inbox has its own copy (runbook). */
export const WEBHOOK_RETENTION_DAYS = 30;
export const WEBHOOK_RETENTION_BATCH = 5_000;

/** The job will still finish by itself. */
const isPending = async (job: Job): Promise<boolean> => {
  const state = await job.getState();
  return state !== 'completed' && state !== 'failed' && state !== 'unknown';
};

/**
 * Repairs what a crash or a Valkey outage left behind (production readiness review). The normal
 * path stores first and queues second, so a stored row without a job is always possible; these
 * sweeps find such rows. Only ids cross workspaces here (rule 1).
 */
@Injectable()
export class RecoveryService {
  private readonly logger = new Logger(RecoveryService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @InjectQueue(META_QUEUE) private readonly metaQueue: Queue,
    @InjectQueue(OUTBOUND_QUEUE) private readonly outboundQueue: Queue,
    private readonly events: AppEvents,
  ) {}

  /** Queues stored Meta deliveries that were never processed. Processing is idempotent. */
  async sweepWebhooks(now = Date.now()): Promise<{ found: number; queued: number }> {
    const { rows } = await this.db.platform.execute<{ id: string }>(
      sql`SELECT id FROM webhook_events
          WHERE processed_at IS NULL
            AND created_at < now() - make_interval(secs => ${WEBHOOKS_SWEEP_MIN_AGE_SECONDS})
            AND created_at > now() - make_interval(secs => ${WEBHOOKS_SWEEP_MAX_AGE_SECONDS})
          ORDER BY created_at LIMIT ${WEBHOOKS_SWEEP_BATCH}`,
    );
    let queued = 0;
    for (const { id } of rows) {
      const existing = await this.metaQueue.getJob(id);
      if (existing) {
        if (await isPending(existing)) continue;
        if (now - (existing.finishedOn ?? 0) < WEBHOOKS_SWEEP_FAILED_EVERY_MS) continue;
        await existing.remove();
      }
      const data: MetaEventJob = { webhookEventId: id };
      await this.metaQueue.add(META_EVENT_JOB, data, { ...META_EVENT_JOB_OPTIONS, jobId: id });
      queued += 1;
    }
    if (queued > 0)
      this.logger.warn({ found: rows.length, queued }, 'Unprocessed events re-queued');
    return { found: rows.length, queued };
  }

  /**
   * Fails outbound messages that wait without a job, so the agent sees them and gets Retry. They
   * are not sent again from here: the customer may have the message already (a crash between
   * Meta's answer and storing it), and a reply sent much later can be worse than none.
   */
  async sweepOutbound(): Promise<{ found: number; failed: number }> {
    const { rows } = await this.db.platform.execute<{
      tenant_id: string;
      message_id: string;
      conversation_id: string;
      created_at: string;
    }>(
      sql`SELECT tenant_id, message_id, conversation_id, created_at::text AS created_at
          FROM app_stale_queued_messages(${OUTBOUND_SWEEP_MIN_AGE_SECONDS}, ${OUTBOUND_SWEEP_BATCH})`,
    );
    let failed = 0;
    for (const row of rows) {
      const existing = await this.outboundQueue.getJob(row.message_id);
      if (existing && (await isPending(existing))) continue;
      const changed = await this.db.withTenant(row.tenant_id, null, (tx) =>
        tx
          .update(messages)
          .set({
            status: 'failed',
            errorCode: 'not_confirmed',
            errorText:
              'We could not confirm that this was sent. Check with the customer before you send it again.',
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(messages.id, row.message_id),
              // The partition key as Postgres printed it: a JS date would cut the microseconds.
              sql`${messages.createdAt} = ${row.created_at}::timestamptz`,
              eq(messages.status, 'queued'),
            ),
          )
          .returning({ id: messages.id }),
      );
      if (changed.length === 0) continue;
      failed += 1;
      await this.events.publish({
        type: 'message.status',
        tenantId: row.tenant_id,
        conversationId: row.conversation_id,
        messageId: row.message_id,
        status: 'failed',
      });
    }
    if (failed > 0) this.logger.error({ found: rows.length, failed }, 'Lost sends marked failed');
    return { found: rows.length, failed };
  }

  /** Deletes raw Meta deliveries past their retention, in batches. Returns how many went. */
  async deleteOldWebhooks(): Promise<number> {
    let total = 0;
    for (;;) {
      const { rows } = await this.db.platform.execute<{ deleted: number }>(
        sql`SELECT app_delete_old_webhook_events(${WEBHOOK_RETENTION_DAYS}, ${WEBHOOK_RETENTION_BATCH})
            AS deleted`,
      );
      const deleted = rows[0]?.deleted ?? 0;
      total += deleted;
      if (deleted < WEBHOOK_RETENTION_BATCH) return total;
    }
  }
}
