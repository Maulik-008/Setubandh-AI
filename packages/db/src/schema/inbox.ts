import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ATTACHMENT_STATUSES,
  CHANNEL_TYPES,
  CONVERSATION_MODES,
  CONVERSATION_SOURCES,
  CONVERSATION_STATUSES,
  type AttachmentStatus,
  type ChannelType,
  type ConversationMode,
  type ConversationSource,
  type ConversationStatus,
} from '@setubandh/shared';
import { channels } from './channels';
import { id, oneOf, timestamps } from './columns';
import { memberships, tenants } from './platform';

// Contacts, conversations, the message dedup table and attachments (M1-18; requirements §11.3).
// All tenant scope: RLS through tenantIsolationSql (migration 0015). `messages` is partitioned
// and lives in the hand-written migration 0014 (src/schema/messages.ts).

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/** A customer. One contact can have identities on several channels (merging comes later). */
export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    phoneE164: text('phone_e164'),
    email: text('email'),
    avatarUrl: text('avatar_url'),
    customFields: jsonb('custom_fields').$type<Record<string, unknown>>().notNull().default({}),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** True once an agent edited the name: WhatsApp profile names no longer overwrite it. */
    nameEdited: boolean('name_edited').notNull().default(false),
    blocked: boolean('blocked').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('contacts_tenant_phone_idx').on(t.tenantId, t.phoneE164),
    // Inbox search by name (M1-20; requirements §11.5).
    index('contacts_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
  ],
);

/** How a contact is known on one channel: the WhatsApp `wa_id`, a PSID or an IGSID. */
export const contactIdentities = pgTable(
  'contact_identities',
  {
    id: id(),
    tenantId: tenantId(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    channelType: text('channel_type').$type<ChannelType>().notNull(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    /** What the channel says about the person, e.g. `{ name }` from WhatsApp. */
    /** What the channel told us: name; Instagram also gives a username (M1-25). */
    profile: jsonb('profile')
      .$type<{ name?: string | null; username?: string | null }>()
      .notNull()
      .default({}),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('contact_identities_channel_external_unique').on(
      t.tenantId,
      t.channelId,
      t.externalId,
    ),
    index('contact_identities_tenant_contact_idx').on(t.tenantId, t.contactId),
    check('contact_identities_channel_type_check', oneOf('channel_type', CHANNEL_TYPES)),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    tenantId: tenantId(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    status: text('status').$type<ConversationStatus>().notNull().default('open'),
    mode: text('mode').$type<ConversationMode>().notNull().default('human'),
    /** The member who owns it (M1-23). Removing the member unassigns it. */
    assigneeMembershipId: uuid('assignee_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    source: text('source').$type<ConversationSource>().notNull().default('dm'),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }),
    lastOutboundAt: timestamp('last_outbound_at', { withTimezone: true }),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    /** WhatsApp's 24-hour customer service window ends here; free-form replies need it open. */
    windowExpiresAt: timestamp('window_expires_at', { withTimezone: true }),
    lastMessagePreview: text('last_message_preview'),
    unreadCount: integer('unread_count').notNull().default(0),
    summary: text('summary'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('conversations_tenant_status_activity_idx').on(
      t.tenantId,
      t.status,
      t.lastActivityAt.desc(),
    ),
    index('conversations_tenant_contact_idx').on(t.tenantId, t.contactId),
    // Mine / Unassigned views and their counts (M1-20; requirements §11.5).
    index('conversations_tenant_assignee_status_idx').on(
      t.tenantId,
      t.assigneeMembershipId,
      t.status,
    ),
    index('conversations_channel_idx').on(t.channelId),
    // At most one unresolved conversation per contact and channel (M1-18 spec).
    uniqueIndex('conversations_one_unresolved_unique')
      .on(t.tenantId, t.channelId, t.contactId)
      .where(sql`status <> 'resolved'`),
    check('conversations_status_check', oneOf('status', CONVERSATION_STATUSES)),
    check('conversations_mode_check', oneOf('mode', CONVERSATION_MODES)),
    check('conversations_source_check', oneOf('source', CONVERSATION_SOURCES)),
    check('conversations_unread_check', sql`unread_count >= 0`),
  ],
);

/**
 * One row per channel message id (requirements §10.4): inserting it first makes a redelivered
 * webhook a no-op, and status updates find their message (and its partition) through it.
 */
export const messageExternalIds = pgTable(
  'message_external_ids',
  {
    tenantId: tenantId(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    messageId: uuid('message_id').notNull(),
    messageCreatedAt: timestamp('message_created_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.channelId, t.externalId] }),
    index('message_external_ids_channel_idx').on(t.channelId),
  ],
);

/**
 * Media of a message, copied from the channel into object storage by `media.download`.
 * `message_id` has no foreign key: `messages` is partitioned (the key would need created_at).
 */
export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    tenantId: tenantId(),
    messageId: uuid('message_id').notNull(),
    messageCreatedAt: timestamp('message_created_at', { withTimezone: true }).notNull(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    /** The content type it belongs to: image, video, audio, document, sticker. */
    kind: text('kind').notNull(),
    mime: text('mime'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    storageKey: text('storage_key'),
    externalMediaId: text('external_media_id'),
    sha256: text('sha256'),
    filename: text('filename'),
    status: text('status').$type<AttachmentStatus>().notNull().default('pending'),
    error: text('error'),
    ...timestamps,
  },
  (t) => [
    index('attachments_tenant_message_idx').on(t.tenantId, t.messageId),
    index('attachments_channel_idx').on(t.channelId),
    // The media sweep finds attachments stuck in `pending` (migration 0017).
    index('attachments_pending_created_idx')
      .on(t.createdAt)
      .where(sql`status = 'pending'`),
    check('attachments_status_check', oneOf('status', ATTACHMENT_STATUSES)),
  ],
);

/**
 * `Idempotency-Key` of message sends (M1-21; requirements §12.1): the same key from the same
 * member within 24 hours returns the first message instead of sending twice. Written in the same
 * transaction as the message; an older row is taken over by the next send with that key.
 */
export const messageIdempotencyKeys = pgTable(
  'message_idempotency_keys',
  {
    tenantId: tenantId(),
    membershipId: uuid('membership_id').notNull(),
    key: text('key').notNull(),
    messageId: uuid('message_id').notNull(),
    messageCreatedAt: timestamp('message_created_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.membershipId, t.key] }),
    index('message_idempotency_keys_created_idx').on(t.createdAt),
  ],
);

/**
 * Private notes on a conversation (M1-21; FR-INBOX-16): never sent to the customer. `mentions`
 * holds the memberships the author @mentioned; each gets a notification. The author's membership
 * may later be removed: the thread then shows "Former member".
 */
export const notes = pgTable(
  'notes',
  {
    id: id(),
    tenantId: tenantId(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    authorMembershipId: uuid('author_membership_id').notNull(),
    body: text('body').notNull(),
    mentions: uuid('mentions')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    ...timestamps,
  },
  (t) => [index('notes_tenant_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt)],
);

/**
 * In-app notifications for one member (requirements §11.3). M1-21 writes `mention` rows; M1-29
 * adds the other events and the notification centre that lists and reads them. `data` carries ids and short display
 * text, never a customer's message.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    tenantId: tenantId(),
    membershipId: uuid('membership_id').notNull(),
    type: text('type').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notifications_tenant_member_idx').on(t.tenantId, t.membershipId, t.createdAt),
    /** The bell's unread count (M1-29). */
    index('notifications_unread_idx')
      .on(t.tenantId, t.membershipId)
      .where(sql`${t.readAt} IS NULL`),
  ],
);

/**
 * Saved replies (requirements §11.3 `canned_responses`, FR-INBOX-47). `owner_membership_id` null
 * means shared with the workspace; otherwise only that member sees it. A shortcut is unique within
 * its scope (shared, or one member's own), so `/thanks` can be both a shared and a personal reply.
 */
export const cannedResponses = pgTable(
  'canned_responses',
  {
    id: id(),
    tenantId: tenantId(),
    ownerMembershipId: uuid('owner_membership_id'),
    shortcut: text('shortcut').notNull(),
    body: text('body').notNull(),
    ...timestamps,
  },
  (t) => [
    unique('canned_responses_scope_shortcut_uq')
      .on(t.tenantId, t.ownerMembershipId, t.shortcut)
      .nullsNotDistinct(),
  ],
);
