import { Injectable } from '@nestjs/common';
import {
  AppError,
  z,
  type ConversationCountsResponse,
  type ConversationListQuery,
  type ConversationListResponse,
} from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { MembershipService } from '../tenancy';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';

/** Keyset cursor: the last row's `last_activity_at` (Postgres text, microseconds kept) and id. */
const cursorSchema = z.tuple([z.string().min(10).max(40), z.uuid()]);

export function encodeCursor(lastActivityAt: string, id: string): string {
  return Buffer.from(JSON.stringify([lastActivityAt, id])).toString('base64url');
}

function decodeCursor(cursor: string): { lastActivityAt: string; id: string } {
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    );
    if (parsed.success && !Number.isNaN(Date.parse(parsed.data[0]))) {
      return { lastActivityAt: parsed.data[0], id: parsed.data[1] };
    }
  } catch {
    // Falls through to the validation error.
  }
  throw new AppError('VALIDATION_FAILED', { details: { fields: { cursor: 'Invalid cursor.' } } });
}

/** The inbox list (M1-20; requirements FR-INBOX-01..05). */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly repo: ConversationsRepository,
    private readonly events: AppEventsPublisher,
    private readonly memberships: MembershipService,
  ) {}

  async list(viewer: InboxViewer, query: ConversationListQuery): Promise<ConversationListResponse> {
    const rows = await this.repo.list(viewer, {
      view: query.view,
      channelId: query.channelId,
      q: query.q,
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor) : undefined,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const names = await this.memberships.names(viewer.tenantId, [
      ...new Set(page.flatMap((r) => (r.assigneeMembershipId ? [r.assigneeMembershipId] : []))),
    ]);
    return {
      data: page.map((r) => ({
        id: r.id,
        status: r.status,
        channel: { id: r.channelId, type: r.channelType, name: r.channelName },
        contact: { id: r.contactId, name: r.contactName, phone: r.contactPhone },
        assignee: r.assigneeMembershipId
          ? {
              membershipId: r.assigneeMembershipId,
              // A member who left keeps their conversations until they are reassigned (M1-23).
              name: names.get(r.assigneeMembershipId) ?? 'Former member',
            }
          : null,
        lastMessagePreview: r.lastMessagePreview,
        lastActivityAt: r.lastActivityAt.toISOString(),
        unreadCount: r.unreadCount,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.cursorAt, last.id) : null,
    };
  }

  counts(viewer: InboxViewer, channelId?: string): Promise<ConversationCountsResponse> {
    return this.repo.counts(viewer, channelId);
  }

  /**
   * Opening a conversation clears its unread count (M1-20). The count belongs to the conversation
   * (requirements §11.3), so it clears for the whole team, and every open inbox refreshes.
   */
  async markRead(viewer: InboxViewer, conversationId: string): Promise<void> {
    if (!(await this.repo.markRead(viewer, conversationId))) throw new AppError('NOT_FOUND');
    await this.events.publish({
      type: 'conversation.changed',
      tenantId: viewer.tenantId,
      conversationId,
    });
  }
}
