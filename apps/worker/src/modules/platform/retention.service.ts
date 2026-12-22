import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { attachments, inArray, sql, tenants, type Database } from '@setubandh/db';
import { RETENTION_TENANT_JOB, type RetentionTenantJob } from '@setubandh/shared';
import type { Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { ObjectStorage } from '../../core/storage';
import { PLATFORM_QUEUE } from './queue';

/** Rows removed per statement, so one run never holds a long lock (plan P10-03). */
export const RETENTION_BATCH = 500;
/**
 * The shortest history kept. A plan or override of 0 months would otherwise empty a live inbox,
 * so it counts as 1.
 */
export const RETENTION_MIN_MONTHS = 1;

export interface RetentionResult {
  months: number;
  cutoff: string;
  attachments: number;
  externalIds: number;
  messages: number;
  previewsCleared: number;
}

/**
 * Message history retention (M1-32; plan §6.2 `historyMonths`, P10-03): every day each workspace
 * loses the messages older than its plan allows, with their media and dedup keys. The months are
 * the plan's value or an unexpired admin override (the M1-31 rule). Idempotent: a rerun finds
 * nothing. Only ids and months cross workspaces; the deleting runs inside withTenant.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @InjectQueue(PLATFORM_QUEUE) private readonly queue: Queue,
    private readonly storage: ObjectStorage,
  ) {}

  /** One `retention.tenant` job per workspace; the job id carries the day, so a repeat is a no-op. */
  async fanOut(now = new Date()): Promise<number> {
    const rows = await this.db.platform.select({ id: tenants.id }).from(tenants);
    const day = now.toISOString().slice(0, 10);
    for (const row of rows) {
      const data: RetentionTenantJob = { tenantId: row.id };
      await this.queue.add(RETENTION_TENANT_JOB, data, {
        jobId: `retention-${row.id}-${day}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: { age: 7 * 86_400 },
        removeOnFail: { age: 30 * 86_400 },
      });
    }
    return rows.length;
  }

  /** The history this workspace keeps, in months. Null when the workspace is gone. */
  async historyMonths(tenantId: string): Promise<number | null> {
    const { rows } = await this.db.platform.execute<{ months: number | null }>(
      sql`SELECT coalesce(o.value, (p.limits->>'historyMonths')::int) AS months
          FROM tenants t
          JOIN plans p ON p.id = coalesce(t.plan_id, (SELECT id FROM plans WHERE code = 'beta'))
          LEFT JOIN entitlement_overrides o
            ON o.tenant_id = t.id AND o.key = 'historyMonths'
           AND (o.expires_at IS NULL OR o.expires_at > now())
          WHERE t.id = ${tenantId}`,
    );
    const months = rows[0]?.months;
    return months === undefined || months === null ? null : Math.max(RETENTION_MIN_MONTHS, months);
  }

  async run(tenantId: string, now = new Date()): Promise<RetentionResult | null> {
    const months = await this.historyMonths(tenantId);
    if (months === null) return null;
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    const result: RetentionResult = {
      months,
      cutoff: cutoff.toISOString(),
      attachments: 0,
      externalIds: 0,
      messages: 0,
      previewsCleared: 0,
    };

    // Media first: the stored object goes before the row that points at it.
    for (;;) {
      const batch = await this.db.withTenant(tenantId, null, async (tx) => {
        const { rows } = await tx.execute<{ id: string; storage_key: string | null }>(
          sql`SELECT id, storage_key FROM attachments
              WHERE message_created_at < ${cutoff} LIMIT ${RETENTION_BATCH}`,
        );
        return rows;
      });
      if (batch.length === 0) break;
      const keys = batch.flatMap((r) => (r.storage_key ? [r.storage_key] : []));
      if (keys.length > 0) await this.storage.delete(tenantId, keys);
      const ids = batch.map((r) => r.id);
      await this.db.withTenant(tenantId, null, (tx) =>
        tx.delete(attachments).where(inArray(attachments.id, ids)),
      );
      result.attachments += batch.length;
    }

    result.externalIds = await this.deleteInBatches(
      tenantId,
      sql`DELETE FROM message_external_ids WHERE (channel_id, external_id) IN (
            SELECT channel_id, external_id FROM message_external_ids
            WHERE message_created_at < ${cutoff} LIMIT ${RETENTION_BATCH})`,
    );
    result.messages = await this.deleteInBatches(
      tenantId,
      sql`DELETE FROM messages WHERE (id, created_at) IN (
            SELECT id, created_at FROM messages
            WHERE created_at < ${cutoff} LIMIT ${RETENTION_BATCH})`,
    );
    // The list's preview is a copy of the last message: it goes with the history.
    const cleared = await this.db.withTenant(tenantId, null, (tx) =>
      tx.execute(
        sql`UPDATE conversations SET last_message_preview = NULL
            WHERE last_activity_at < ${cutoff} AND last_message_preview IS NOT NULL`,
      ),
    );
    result.previewsCleared = cleared.rowCount ?? 0;

    if (result.attachments + result.externalIds + result.messages + result.previewsCleared > 0) {
      this.logger.log({ tenantId, ...result }, 'Message history trimmed');
    }
    return result;
  }

  private async deleteInBatches(tenantId: string, statement: ReturnType<typeof sql>) {
    let total = 0;
    for (;;) {
      const res = await this.db.withTenant(tenantId, null, (tx) => tx.execute(statement));
      const n = res.rowCount ?? 0;
      total += n;
      if (n < RETENTION_BATCH) return total;
    }
  }
}
