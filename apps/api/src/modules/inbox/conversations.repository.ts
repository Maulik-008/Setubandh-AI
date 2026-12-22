import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  attachments,
  channels,
  contacts,
  conversations,
  desc,
  eq,
  isNull,
  messages,
  ne,
  or,
  sql,
  type Database,
  type SQL,
} from '@setubandh/db';
import type { ConversationView, Permission } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

/** Who is asking: the list only ever holds conversations they may see. */
export interface InboxViewer {
  tenantId: string;
  userId: string;
  membershipId: string;
  permissions: readonly Permission[];
}

export interface ListFilter {
  view: ConversationView;
  channelId?: string;
  q?: string;
  limit: number;
  /** Keyset position: the last row's `last_activity_at` (Postgres text, full precision) and id. */
  after?: { lastActivityAt: string; id: string };
}

/** `%`, `_` and `\` match literally inside ILIKE patterns. */
const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The same rule as `canSeeConversation` (visibility.ts), as SQL: see all, or assigned to me, or
 * unassigned with `inbox.view_unassigned`.
 */
export function visibleTo(viewer: InboxViewer): SQL | undefined {
  if (viewer.permissions.includes('inbox.view_all')) return undefined;
  const mine = eq(conversations.assigneeMembershipId, viewer.membershipId);
  return viewer.permissions.includes('inbox.view_unassigned')
    ? or(mine, isNull(conversations.assigneeMembershipId))
    : mine;
}

function inView(view: ConversationView, viewer: InboxViewer): SQL | undefined {
  const unresolved = ne(conversations.status, 'resolved');
  switch (view) {
    case 'all':
      return unresolved;
    case 'mine':
      return and(unresolved, eq(conversations.assigneeMembershipId, viewer.membershipId));
    case 'unassigned':
      return and(unresolved, isNull(conversations.assigneeMembershipId));
    case 'resolved':
      return eq(conversations.status, 'resolved');
  }
}

/**
 * Search (FR-INBOX-05): contact name (trigram index), phone digits, Instagram handle, or a word in any message of
 * the conversation (full-text index on `app_message_search_vector`, migration 0018).
 */
function matches(q: string): SQL {
  const pattern = `%${likeEscape(q)}%`;
  const digits = q.replace(/\D/g, '');
  const terms: SQL[] = [
    sql`${contacts.name} ILIKE ${pattern}`,
    sql`EXISTS (SELECT 1 FROM messages m
      WHERE m.tenant_id = ${conversations.tenantId} AND m.conversation_id = ${conversations.id}
        AND app_message_search_vector(m.content) @@ websearch_to_tsquery('simple', ${q}))`,
  ];
  if (digits.length >= 3) terms.push(sql`${contacts.phoneE164} LIKE ${`%${digits}%`}`);
  // An Instagram handle, with or without the @ (M1-25).
  const handle = q.replace(/^@/, '');
  if (handle.length >= 2) {
    terms.push(sql`EXISTS (SELECT 1 FROM contact_identities ci
      WHERE ci.tenant_id = ${conversations.tenantId} AND ci.contact_id = ${conversations.contactId}
        AND ci.profile->>'username' ILIKE ${`%${likeEscape(handle)}%`})`);
  }
  return or(...terms)!;
}

/** What a list row (and the open conversation's header) reads. */
const LIST_COLUMNS = {
  id: conversations.id,
  status: conversations.status,
  assigneeMembershipId: conversations.assigneeMembershipId,
  lastMessagePreview: conversations.lastMessagePreview,
  lastActivityAt: conversations.lastActivityAt,
  cursorAt: sql<string>`${conversations.lastActivityAt}::text`,
  unreadCount: conversations.unreadCount,
  windowExpiresAt: conversations.windowExpiresAt,
  channelId: channels.id,
  channelType: channels.type,
  channelName: channels.name,
  channelStatus: channels.status,
  contactId: contacts.id,
  contactName: contacts.name,
  contactPhone: contacts.phoneE164,
};

/** Conversation reads and writes for the inbox. Tenant data: withTenant only (rule 1). */
@Injectable()
export class ConversationsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Who the conversation is assigned to, or undefined when it is not in this workspace. */
  async findAssignee(tenantId: string, conversationId: string) {
    const [row] = await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .select({ assigneeMembershipId: conversations.assigneeMembershipId })
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .limit(1),
    );
    return row;
  }

  /**
   * A contact's conversations that the viewer may see, newest activity first (M1-27, the contact
   * panel). The (tenant_id, contact_id) index serves it.
   */
  contactConversations(viewer: InboxViewer, contactId: string, limit: number) {
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          id: conversations.id,
          status: conversations.status,
          lastActivityAt: conversations.lastActivityAt,
          lastMessagePreview: conversations.lastMessagePreview,
          channelId: channels.id,
          channelType: channels.type,
          channelName: channels.name,
        })
        .from(conversations)
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(and(eq(conversations.contactId, contactId), visibleTo(viewer)))
        .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
        .limit(limit),
    );
  }

  /**
   * Open conversations the viewer may see whose last message is the customer's (M1-28 Home),
   * oldest wait first. Waiting since = the first contact message after the last outbound one
   * that is not a system event and did not fail. Messages sent from Meta's own inbox count as
   * answers, so this reads the messages rather than `last_outbound_at`. One aggregate pass over
   * the open conversations' messages (per-row subqueries touched every partition: 2.3 s against
   * 6 ms for 5,000 open conversations in the sandbox).
   */
  async waiting(viewer: InboxViewer, limit: number) {
    const visible = visibleTo(viewer);
    const { rows } = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx.execute<{
        id: string;
        contact_name: string;
        channel_type: string;
        preview: string | null;
        waiting_since: string;
        window_expires_at: string | null;
        total: number;
      }>(sql`
        WITH open_conv AS (
          SELECT ${conversations.id} AS id FROM ${conversations}
          WHERE ${conversations.status} = 'open' AND ${conversations.lastInboundAt} IS NOT NULL
            ${visible ? sql`AND ${visible}` : sql``}
        ),
        answers AS (
          SELECT m.conversation_id, max(m.sent_at) AS last_answer
          FROM messages m JOIN open_conv oc ON oc.id = m.conversation_id
          WHERE m.direction = 'out' AND m.sender_type <> 'system'
            AND m.status IS DISTINCT FROM 'failed'
          GROUP BY m.conversation_id
        ),
        waits AS (
          SELECT m.conversation_id, min(m.sent_at) AS waiting_since
          FROM messages m
          JOIN open_conv oc ON oc.id = m.conversation_id
          LEFT JOIN answers a ON a.conversation_id = m.conversation_id
          WHERE m.direction = 'in' AND m.sender_type = 'contact'
            AND m.sent_at > COALESCE(a.last_answer, '-infinity'::timestamptz)
          GROUP BY m.conversation_id
        ),
        ranked AS (
          SELECT w.conversation_id, w.waiting_since, count(*) OVER ()::int AS total
          FROM waits w
          ORDER BY w.waiting_since ASC, w.conversation_id
          LIMIT ${limit}
        )
        SELECT r.conversation_id AS id, ${contacts.name} AS contact_name,
               ${channels.type} AS channel_type, ${conversations.lastMessagePreview} AS preview,
               r.waiting_since, ${conversations.windowExpiresAt} AS window_expires_at, r.total
        FROM ranked r
        INNER JOIN ${conversations} ON ${conversations.id} = r.conversation_id
        INNER JOIN ${contacts} ON ${contacts.id} = ${conversations.contactId}
        INNER JOIN ${channels} ON ${channels.id} = ${conversations.channelId}
        ORDER BY r.waiting_since ASC, r.conversation_id
      `),
    );
    return {
      total: rows[0]?.total ?? 0,
      items: rows.map((r) => ({
        conversationId: r.id,
        contactName: r.contact_name,
        channelType: r.channel_type,
        preview: r.preview,
        waitingSince: new Date(r.waiting_since),
        windowExpiresAt: r.window_expires_at ? new Date(r.window_expires_at) : null,
      })),
    };
  }

  /** Every conversation of a contact, newest first, whoever may see it: for realtime events. */
  async contactConversationIds(tenantId: string, contactId: string, limit: number) {
    const rows = await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.contactId, contactId))
        .orderBy(desc(conversations.lastActivityAt))
        .limit(limit),
    );
    return rows.map((r) => r.id);
  }

  /** One page, newest activity first; `limit + 1` rows are read to know if there is more. */
  list(viewer: InboxViewer, filter: ListFilter) {
    const where = and(
      visibleTo(viewer),
      inView(filter.view, viewer),
      filter.channelId ? eq(conversations.channelId, filter.channelId) : undefined,
      filter.q ? matches(filter.q) : undefined,
      filter.after
        ? sql`(${conversations.lastActivityAt}, ${conversations.id}) < (${filter.after.lastActivityAt}::timestamptz, ${filter.after.id}::uuid)`
        : undefined,
    );
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select(LIST_COLUMNS)
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(where)
        .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
        .limit(filter.limit + 1),
    );
  }

  /** One conversation as a list row, or undefined when it is missing or not visible. */
  async findOne(viewer: InboxViewer, conversationId: string) {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select(LIST_COLUMNS)
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(and(eq(conversations.id, conversationId), visibleTo(viewer)))
        .limit(1),
    );
    return row;
  }

  /**
   * One page of a thread, newest first (ordered by the channel's clock, §10.4), each message with
   * its stored media. The caller has checked the conversation is visible.
   */
  messages(
    viewer: InboxViewer,
    conversationId: string,
    page: { limit: number; after?: { sentAt: string; id: string }; onlyId?: string },
  ) {
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          id: messages.id,
          direction: messages.direction,
          senderType: messages.senderType,
          senderMembershipId: messages.senderMembershipId,
          content: messages.content,
          status: messages.status,
          errorCode: messages.errorCode,
          errorText: messages.errorText,
          sentAt: messages.sentAt,
          cursorAt: sql<string>`${messages.sentAt}::text`,
          attachmentId: attachments.id,
          attachmentStatus: attachments.status,
          attachmentMime: attachments.mime,
          attachmentFilename: attachments.filename,
          attachmentSize: attachments.sizeBytes,
        })
        .from(messages)
        .leftJoin(
          attachments,
          and(
            eq(attachments.messageId, messages.id),
            eq(attachments.messageCreatedAt, messages.createdAt),
          ),
        )
        .where(
          and(
            eq(messages.conversationId, conversationId),
            page.onlyId ? eq(messages.id, page.onlyId) : undefined,
            page.after
              ? sql`(${messages.sentAt}, ${messages.id}) < (${page.after.sentAt}::timestamptz, ${page.after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(messages.sentAt), desc(messages.id))
        .limit(page.limit + 1),
    );
  }

  /** Counts per view (FR-INBOX-02), with the channel filter and the viewer's visibility. */
  async counts(viewer: InboxViewer, channelId?: string) {
    const unresolved = sql`${conversations.status} <> 'resolved'`;
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          all: sql<number>`count(*) FILTER (WHERE ${unresolved})::int`,
          mine: sql<number>`count(*) FILTER (WHERE ${unresolved} AND ${conversations.assigneeMembershipId} = ${viewer.membershipId})::int`,
          unassigned: sql<number>`count(*) FILTER (WHERE ${unresolved} AND ${conversations.assigneeMembershipId} IS NULL)::int`,
          resolved: sql<number>`count(*) FILTER (WHERE ${conversations.status} = 'resolved')::int`,
        })
        .from(conversations)
        .where(
          and(visibleTo(viewer), channelId ? eq(conversations.channelId, channelId) : undefined),
        ),
    );
    return row ?? { all: 0, mine: 0, unassigned: 0, resolved: 0 };
  }

  /** Clears the unread count; false when the conversation is not in this workspace. */
  async markRead(viewer: InboxViewer, conversationId: string): Promise<boolean> {
    const rows = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .update(conversations)
        .set({ unreadCount: 0 })
        .where(and(eq(conversations.id, conversationId), visibleTo(viewer)))
        .returning({ id: conversations.id }),
    );
    return rows.length > 0;
  }
}
