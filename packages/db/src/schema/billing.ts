import { LIMIT_KEYS, type Limits } from '@setubandh/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { platformAdmins } from './admin';
import { id, oneOf, timestamps } from './columns';
import { tenants } from './platform';

// Platform scope (requirements §11.2): beta limits and signup mode (M1-31). No RLS: read by the
// billing (entitlements), auth (signup) and platform-admin modules only.

/** One row in MVP 1: `beta` (plan §6.2). Limits are a JSON object (requirements §11.1). */
export const plans = pgTable('plans', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  isPublic: boolean('is_public').notNull().default(false),
  sort: integer('sort').notNull().default(0),
  limits: jsonb('limits').$type<Limits>().notNull(),
  features: jsonb('features').$type<Record<string, unknown>>().notNull().default({}),
  version: integer('version').notNull().default(1),
  ...timestamps,
});

/** An admin's change to one limit for one tenant, optionally until a date. */
export const entitlementOverrides = pgTable(
  'entitlement_overrides',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: integer('value').notNull(),
    reason: text('reason').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => platformAdmins.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    primaryKey({ name: 'entitlement_overrides_pkey', columns: [t.tenantId, t.key] }),
    check('entitlement_overrides_key_check', oneOf('key', LIMIT_KEYS)),
    check('entitlement_overrides_value_check', sql`value >= 0`),
  ],
);

/** Platform settings by key, e.g. `signup_mode` (plan §4.1). */
export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedBy: uuid('updated_by').references(() => platformAdmins.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Codes handed out during the private pilot. Only the SHA-256 of a code is stored. */
export const inviteCodes = pgTable(
  'invite_codes',
  {
    id: id(),
    codeHash: text('code_hash').notNull().unique(),
    hint: text('hint').notNull(),
    label: text('label').notNull(),
    maxUses: integer('max_uses').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => platformAdmins.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    check(
      'invite_codes_uses_check',
      sql`max_uses BETWEEN 1 AND 100 AND used_count BETWEEN 0 AND max_uses`,
    ),
    index('invite_codes_created_idx').on(t.createdAt, t.id),
  ],
);
