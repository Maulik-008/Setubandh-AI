import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { MetaAssetIds } from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';

// Webhook deliveries (M1-15; requirements §10.4, §11). Created by the hand-written migration
// 0010 (monthly partitions, like the audit logs), so this file is left out of drizzle-kit's diff
// (drizzle.config.ts) and only describes the table for queries.

export const WEBHOOK_SOURCES = ['meta'] as const;
export type WebhookSource = (typeof WEBHOOK_SOURCES)[number];

/** Why the worker could not process an event; `null` when it was processed normally. */
/** `scrubbed` (M1-32): the payload was replaced after a data deletion request. */
export const WEBHOOK_EVENT_ERRORS = ['unrouted', 'status_target_missing', 'scrubbed'] as const;
export type WebhookEventError = (typeof WEBHOOK_EVENT_ERRORS)[number];

/**
 * Platform scope: one row per verified delivery. `tenant_id` is null when no `channel_routes`
 * row matched its asset ids ("unrouted", listed in Admin lite, M1-30).
 */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id')
      .notNull()
      .$defaultFn(() => uuidv7()),
    source: text('source').$type<WebhookSource>().notNull(),
    tenantId: uuid('tenant_id'),
    /** The asset ids the delivery carried, by route type. */
    externalIds: jsonb('external_ids').$type<MetaAssetIds>().notNull().default({}),
    /** The delivery exactly as Meta sent it. Never logged (rule 7). */
    payload: jsonb('payload').$type<unknown>().notNull(),
    /** Always true: requests with an invalid signature are refused and never stored. */
    signatureValid: boolean('signature_valid').notNull().default(true),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.id, t.createdAt] })],
);
