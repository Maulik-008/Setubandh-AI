import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import {
  CHANNEL_ROUTE_TYPES,
  CHANNEL_STATUS_REASONS,
  CHANNEL_STATUSES,
  CHANNEL_TYPES,
  type ChannelRouteType,
  type ChannelStatus,
  type ChannelStatusReason,
  type ChannelType,
  type WaQualityRating,
  type WaTemplateStatus,
} from '@setubandh/shared';
import { id, oneOf, timestamps } from './columns';
import { tenants } from './platform';

/** WhatsApp facts kept on the channel (`external_meta`). Never credentials. */
export interface WhatsappChannelMeta {
  wabaId: string;
  displayNumber: string | null;
  verifiedName: string | null;
  quality: WaQualityRating;
  tier: string | null;
}

/** Messenger facts (M1-24): the Page this channel is. */
export interface MessengerChannelMeta {
  pageId: string;
}

/** Instagram facts (M1-24): messages go through the linked Page, so its id is kept here. */
export interface InstagramChannelMeta {
  pageId: string;
  username: string | null;
}

export type ChannelMeta = WhatsappChannelMeta | MessengerChannelMeta | InstagramChannelMeta;

/**
 * Tenant scope (M1-16; requirements §11): one connected channel. RLS through
 * tenantIsolationSql (migration 0012). `credentials_enc` is AES-256-GCM sealed JSON (token, PIN)
 * and is never returned by any endpoint.
 */
export const channels = pgTable(
  'channels',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    type: text('type').$type<ChannelType>().notNull(),
    name: text('name').notNull(),
    status: text('status').$type<ChannelStatus>().notNull().default('connected'),
    /** The Meta asset this channel is: WhatsApp phone number id, Page id or Instagram id. */
    externalId: text('external_id').notNull(),
    externalMeta: jsonb('external_meta').$type<ChannelMeta>().notNull(),
    credentialsEnc: text('credentials_enc').notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    /** Why the channel needs attention (M1-26); null when connected or disconnected. */
    statusReason: text('status_reason').$type<ChannelStatusReason>(),
    lastWebhookAt: timestamp('last_webhook_at', { withTimezone: true }),
    tokenCheckedAt: timestamp('token_checked_at', { withTimezone: true }),
    /** When Meta says the token expires (M1-26 daily check); null for tokens that do not. */
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('channels_tenant_type_idx').on(t.tenantId, t.type),
    check('channels_type_check', oneOf('type', CHANNEL_TYPES)),
    check('channels_status_check', oneOf('status', CHANNEL_STATUSES)),
    check(
      'channels_status_reason_check',
      sql`status_reason IS NULL OR ${oneOf('status_reason', CHANNEL_STATUS_REASONS)}`,
    ),
  ],
);

/** Tenant scope (M1-16): message templates synced from the WABA. RLS (migration 0012). */
export const waTemplates = pgTable(
  'wa_templates',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    language: text('language').notNull(),
    category: text('category'),
    status: text('status').$type<WaTemplateStatus>().notNull(),
    components: jsonb('components').$type<Record<string, unknown>[]>().notNull().default([]),
    quality: text('quality'),
    rejectedReason: text('rejected_reason'),
    externalId: text('external_id'),
    ...timestamps,
  },
  (t) => [
    index('wa_templates_tenant_channel_idx').on(t.tenantId, t.channelId),
    uniqueIndex('wa_templates_channel_name_language_unique').on(t.channelId, t.name, t.language),
  ],
);

/**
 * Platform scope (M1-15; requirements §11.2): maps a Meta asset id to the workspace that owns it.
 * Read by the webhook ingress before any workspace is known, so it has no RLS. Rows are written
 * by channel connects (M1-16, M1-24) and every query names the asset or the tenant explicitly.
 */
export const channelRoutes = pgTable(
  'channel_routes',
  {
    id: id(),
    externalType: text('external_type').$type<ChannelRouteType>().notNull(),
    externalId: text('external_id').notNull(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_routes_external_unique').on(t.externalType, t.externalId),
    index('channel_routes_tenant_idx').on(t.tenantId),
    index('channel_routes_channel_idx').on(t.channelId),
    check('channel_routes_external_type_check', oneOf('external_type', CHANNEL_ROUTE_TYPES)),
  ],
);
