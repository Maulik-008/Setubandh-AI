import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { CHANNEL_ROUTE_TYPES, type ChannelRouteType } from '@setubandh/shared';
import { id, oneOf } from './columns';
import { tenants } from './platform';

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
    /** The channel this asset belongs to (foreign key added with `channels`, M1-16). */
    channelId: uuid('channel_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_routes_external_unique').on(t.externalType, t.externalId),
    index('channel_routes_tenant_idx').on(t.tenantId),
    index('channel_routes_channel_idx').on(t.channelId),
    check('channel_routes_external_type_check', oneOf('external_type', CHANNEL_ROUTE_TYPES)),
  ],
);
