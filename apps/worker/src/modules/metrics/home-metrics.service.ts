import { Inject, Injectable } from '@nestjs/common';
import { homeMetrics, sql, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

export interface HomeMetricsRow {
  openCount: number;
  unassignedCount: number;
  newToday: number;
  medianFirstReplySeconds: number | null;
  firstReplySample: number;
  day: string;
}

/**
 * Home's four numbers (M1-28; definitions in docs/specs/m1-28-home/spec.md). Runs inside
 * `withTenant`, so RLS keeps every count to one workspace.
 *
 * Messages are partitioned on `created_at`, and a message is stored at or after it was sent, so
 * `created_at >= start` is a safe extra filter that lets Postgres skip older partitions.
 */
@Injectable()
export class HomeMetricsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async compute(tenantId: string, timezone: string, now = new Date()): Promise<HomeMetricsRow> {
    const at = now.toISOString();
    return this.db.withTenant(tenantId, null, async (tx) => {
      const { rows } = await tx.execute<{
        open_count: number;
        unassigned_count: number;
        new_today: number;
        median: number | null;
        sample: number;
        day: string;
      }>(sql`
        WITH bounds AS (
          SELECT date_trunc('day', ${at}::timestamptz AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone} AS day_start,
                 (${at}::timestamptz AT TIME ZONE ${timezone})::date AS day,
                 ${at}::timestamptz - interval '7 days' AS week_start
        ),
        -- Conversations whose first contact message was sent in the last 7 days.
        firsts AS (
          SELECT m.conversation_id, min(m.sent_at) AS first_in
          FROM messages m, bounds b
          WHERE m.direction = 'in' AND m.sender_type = 'contact'
            AND m.created_at >= b.week_start AND m.sent_at >= b.week_start
            AND m.sent_at <= ${at}::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM messages e
              WHERE e.tenant_id = m.tenant_id AND e.conversation_id = m.conversation_id
                AND e.direction = 'in' AND e.sender_type = 'contact' AND e.sent_at < b.week_start
            )
          GROUP BY m.conversation_id
        ),
        -- The first reply by a person (an agent in Orbit, or someone in Meta's own inbox).
        replies AS (
          SELECT f.first_in,
                 (SELECT min(r.sent_at) FROM messages r
                  WHERE r.tenant_id = ${tenantId} AND r.conversation_id = f.conversation_id
                    AND r.direction = 'out' AND r.sender_type IN ('agent', 'outside')
                    AND r.sent_at >= f.first_in AND r.sent_at <= ${at}::timestamptz) AS first_reply
          FROM firsts f
        )
        SELECT
          (SELECT count(*)::int FROM conversations WHERE status = 'open') AS open_count,
          (SELECT count(*)::int FROM conversations
             WHERE status = 'open' AND assignee_membership_id IS NULL) AS unassigned_count,
          (SELECT count(*)::int FROM firsts f, bounds b WHERE f.first_in >= b.day_start) AS new_today,
          (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_reply - first_in))
             FROM replies WHERE first_reply IS NOT NULL) AS median,
          (SELECT count(*)::int FROM replies WHERE first_reply IS NOT NULL) AS sample,
          (SELECT day::text FROM bounds) AS day
      `);
      const row = rows[0];
      if (!row) throw new Error('Home metrics query returned no row');
      const result: HomeMetricsRow = {
        openCount: row.open_count,
        unassignedCount: row.unassigned_count,
        newToday: row.new_today,
        medianFirstReplySeconds: row.median === null ? null : Math.round(Number(row.median)),
        firstReplySample: row.sample,
        day: row.day,
      };
      const values = { ...result, computedAt: now };
      await tx
        .insert(homeMetrics)
        .values({ tenantId, ...values })
        .onConflictDoUpdate({ target: homeMetrics.tenantId, set: values });
      return result;
    });
  }
}
