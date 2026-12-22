import { jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type {
  MessageDirection,
  MessageSenderType,
  MessageStatus,
  NormalisedContent,
} from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';

// Messages (M1-18; requirements §11.3, Appendix A). Created by the hand-written migration 0014
// (monthly partitions on created_at, like the audit logs), so this file is left out of
// drizzle-kit's diff (drizzle.config.ts) and only describes the table for queries.

export const messages = pgTable(
  'messages',
  {
    id: uuid('id')
      .notNull()
      .$defaultFn(() => uuidv7()),
    tenantId: uuid('tenant_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    direction: text('direction').$type<MessageDirection>().notNull(),
    senderType: text('sender_type').$type<MessageSenderType>().notNull(),
    senderMembershipId: uuid('sender_membership_id'),
    aiRunId: uuid('ai_run_id'),
    type: text('type').notNull(),
    /** Normalised content (Appendix A). Never logged (rule 7). */
    content: jsonb('content').$type<NormalisedContent>().notNull(),
    externalId: text('external_id'),
    /** Delivery state for outbound messages; null for inbound. */
    status: text('status').$type<MessageStatus>(),
    errorCode: text('error_code'),
    errorText: text('error_text'),
    replyToExternalId: text('reply_to_external_id'),
    /** When the message was sent, by the channel's clock: messages are ordered by it (§10.4). */
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.id, t.createdAt] })],
);
