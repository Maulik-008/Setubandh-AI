import { Injectable } from '@nestjs/common';
import {
  CAPTION_NOT_SENT,
  AppError,
  normalisedContentSchema,
  z,
  type ConversationCountsResponse,
  type ConversationListItem,
  type ConversationListQuery,
  type ConversationListResponse,
  type MessageListQuery,
  type MessageListResponse,
  type ThreadMessage,
} from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { MembershipService } from '../tenancy';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';

type ListRow = Awaited<ReturnType<ConversationsRepository['list']>>[number];

/**
 * Stored content with the schema's defaults applied: rows stored before M1-25 have an
 * `unsupported` content without its channel (they are WhatsApp).
 */
function withDefaults(content: ThreadMessage['content']): ThreadMessage['content'] {
  const parsed = normalisedContentSchema.safeParse(content);
  return parsed.success ? parsed.data : content;
}

/** A removed member keeps their conversations and messages until reassigned (M1-23). */
const FORMER_MEMBER = 'Former member';

/** Keyset cursor: the last row's timestamp (Postgres text, microseconds kept) and id. */
const cursorSchema = z.tuple([z.string().min(10).max(40), z.uuid()]);

export function encodeCursor(at: string, id: string): string {
  return Buffer.from(JSON.stringify([at, id])).toString('base64url');
}

function decodeCursor(cursor: string): { at: string; id: string } {
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    );
    if (parsed.success && !Number.isNaN(Date.parse(parsed.data[0]))) {
      return { at: parsed.data[0], id: parsed.data[1] };
    }
  } catch {
    // Falls through to the validation error.
  }
  throw new AppError('VALIDATION_FAILED', { details: { fields: { cursor: 'Invalid cursor.' } } });
}

const toActivity = (c: { at: string; id: string }) => ({ lastActivityAt: c.at, id: c.id });

function toItem(r: ListRow, names: Map<string, string>): ConversationListItem {
  return {
    id: r.id,
    status: r.status,
    channel: { id: r.channelId, type: r.channelType, name: r.channelName, status: r.channelStatus },
    contact: { id: r.contactId, name: r.contactName, phone: r.contactPhone },
    assignee: r.assigneeMembershipId
      ? {
          membershipId: r.assigneeMembershipId,
          name: names.get(r.assigneeMembershipId) ?? FORMER_MEMBER,
        }
      : null,
    lastMessagePreview: r.lastMessagePreview,
    lastActivityAt: r.lastActivityAt.toISOString(),
    unreadCount: r.unreadCount,
    windowExpiresAt: r.windowExpiresAt?.toISOString() ?? null,
  };
}

/** The inbox list (M1-20; requirements FR-INBOX-01..05) and the thread (M1-21). */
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
      after: query.cursor ? toActivity(decodeCursor(query.cursor)) : undefined,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const names = await this.memberships.names(viewer.tenantId, [
      ...new Set(page.flatMap((r) => (r.assigneeMembershipId ? [r.assigneeMembershipId] : []))),
    ]);
    return {
      data: page.map((r) => toItem(r, names)),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.cursorAt, last.id) : null,
    };
  }

  /** The open conversation's header (deep links have no list row to read it from). */
  async get(viewer: InboxViewer, conversationId: string): Promise<ConversationListItem> {
    const row = await this.repo.findOne(viewer, conversationId);
    if (!row) throw new AppError('NOT_FOUND');
    const names = await this.memberships.names(
      viewer.tenantId,
      row.assigneeMembershipId ? [row.assigneeMembershipId] : [],
    );
    return toItem(row, names);
  }

  /** The thread (M1-21; FR-INBOX-10..12): newest first, every message with who sent it. */
  async messages(
    viewer: InboxViewer,
    conversationId: string,
    query: MessageListQuery,
  ): Promise<MessageListResponse> {
    if (!(await this.repo.findOne(viewer, conversationId))) throw new AppError('NOT_FOUND');
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    return this.threadPage(viewer, conversationId, {
      limit: query.limit,
      after: after && { sentAt: after.at, id: after.id },
    });
  }

  /** One message as the thread shows it (the send response). */
  async message(
    viewer: InboxViewer,
    conversationId: string,
    messageId: string,
  ): Promise<ThreadMessage> {
    const page = await this.threadPage(viewer, conversationId, { limit: 1, onlyId: messageId });
    const found = page.data[0];
    if (!found) throw new AppError('NOT_FOUND');
    return found;
  }

  private async threadPage(
    viewer: InboxViewer,
    conversationId: string,
    query: Parameters<ConversationsRepository['messages']>[2],
  ): Promise<MessageListResponse> {
    const rows = await this.repo.messages(viewer, conversationId, query);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const names = await this.memberships.names(viewer.tenantId, [
      ...new Set(page.flatMap((r) => (r.senderMembershipId ? [r.senderMembershipId] : []))),
    ]);
    return {
      data: page.map((r) => ({
        id: r.id,
        direction: r.direction,
        senderType: r.senderType,
        sender: r.senderMembershipId
          ? {
              membershipId: r.senderMembershipId,
              name: names.get(r.senderMembershipId) ?? FORMER_MEMBER,
            }
          : null,
        content: withDefaults(r.content),
        status: r.status,
        error:
          r.status === 'failed'
            ? { code: r.errorCode ?? 'unknown', text: r.errorText ?? 'The message was not sent.' }
            : r.errorCode === CAPTION_NOT_SENT && r.errorText
              ? { code: CAPTION_NOT_SENT, text: r.errorText }
              : null,
        sentAt: r.sentAt.toISOString(),
        attachment: r.attachmentId
          ? {
              id: r.attachmentId,
              status: r.attachmentStatus!,
              mime: r.attachmentMime,
              filename: r.attachmentFilename,
              sizeBytes: r.attachmentSize,
            }
          : null,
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
