import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  channels,
  contacts,
  conversations,
  desc,
  eq,
  isNull,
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
function visibleTo(viewer: InboxViewer): SQL | undefined {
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
 * Search (FR-INBOX-05): contact name (trigram index), phone digits, or a word in any message of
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
  return or(...terms)!;
}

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
        .select({
          id: conversations.id,
          status: conversations.status,
          assigneeMembershipId: conversations.assigneeMembershipId,
          lastMessagePreview: conversations.lastMessagePreview,
          lastActivityAt: conversations.lastActivityAt,
          cursorAt: sql<string>`${conversations.lastActivityAt}::text`,
          unreadCount: conversations.unreadCount,
          channelId: channels.id,
          channelType: channels.type,
          channelName: channels.name,
          contactId: contacts.id,
          contactName: contacts.name,
          contactPhone: contacts.phoneE164,
        })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(where)
        .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
        .limit(filter.limit + 1),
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
