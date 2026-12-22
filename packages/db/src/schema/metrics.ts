import { date, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './platform';

/**
 * Home's four numbers (M1-28, plan §4.3), one row per workspace. The worker's `metrics.home` job
 * rewrites the row every 5 minutes; the API only reads it. Tenant scope: RLS, forced.
 */
export const homeMetrics = pgTable('home_metrics', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  openCount: integer('open_count').notNull(),
  unassignedCount: integer('unassigned_count').notNull(),
  newToday: integer('new_today').notNull(),
  /** Null when no conversation of the last 7 days has a reply yet. */
  medianFirstReplySeconds: integer('median_first_reply_seconds'),
  firstReplySample: integer('first_reply_sample').notNull(),
  /** The workspace-local date that "today" meant when the row was computed. */
  day: date('day', { mode: 'string' }).notNull(),
  computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
});
