import { Injectable, Logger } from '@nestjs/common';
import { AppError, type CreateNoteRequest, type Note } from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { NotificationsService } from '../notifications';
import { MembershipService } from '../tenancy';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';
import { NotesRepository, type NoteRow } from './notes.repository';
import { canSeeConversation } from './visibility';

const FORMER_MEMBER = 'Former member';
const EXCERPT = 140;

/**
 * Private notes (M1-21; FR-INBOX-16). A note is internal: nothing here touches the channel or the
 * outbound queue, so it can never reach the customer. A mention notifies that member, who must be
 * able to see the conversation. Logs carry ids only (rule 7).
 */
@Injectable()
export class NotesService {
  private readonly logger = new Logger(NotesService.name);

  constructor(
    private readonly repo: NotesRepository,
    private readonly conversations: ConversationsRepository,
    private readonly memberships: MembershipService,
    private readonly events: AppEventsPublisher,
    private readonly notifications: NotificationsService,
  ) {}

  async list(viewer: InboxViewer, conversationId: string): Promise<Note[]> {
    if (!(await this.conversations.findOne(viewer, conversationId))) {
      throw new AppError('NOT_FOUND');
    }
    const rows = await this.repo.list(viewer, conversationId);
    const names = await this.memberships.names(viewer.tenantId, [
      ...new Set(rows.flatMap((r) => [r.authorMembershipId, ...r.mentions])),
    ]);
    return rows.map((r) => toNote(r, names));
  }

  async create(
    viewer: InboxViewer,
    conversationId: string,
    input: CreateNoteRequest,
  ): Promise<Note> {
    const conversation = await this.conversations.findOne(viewer, conversationId);
    if (!conversation) throw new AppError('NOT_FOUND');

    const mentioned = await this.memberships.activeMembers(viewer.tenantId, input.mentions);
    const byId = new Map(mentioned.map((m) => [m.membershipId, m]));
    for (const id of input.mentions) {
      const member = byId.get(id);
      if (!member) {
        throw new AppError('VALIDATION_FAILED', {
          details: { fields: { mentions: 'Mention a current member of this workspace.' } },
        });
      }
      if (!canSeeConversation(member, conversation)) {
        throw new AppError('VALIDATION_FAILED', {
          details: {
            fields: {
              mentions: `${member.name} cannot see this conversation. Assign it to them, or mention someone who can see it.`,
            },
          },
        });
      }
    }
    // Mentioning yourself is allowed in the text, but notifies no one. Each member's switches
    // decide whether the mention reaches them in the app, by browser push, or both (M1-29).
    const delivery = this.notifications.deliveries(
      mentioned.filter((m) => m.membershipId !== viewer.membershipId),
      'mention',
    );
    const names = await this.memberships.names(viewer.tenantId, [viewer.membershipId]);
    const authorName = names.get(viewer.membershipId) ?? FORMER_MEMBER;

    const { note, notified } = await this.repo.create(viewer, {
      conversationId,
      body: input.body,
      mentions: input.mentions,
      notify: delivery.inApp,
      notification: (noteId) => ({
        conversationId,
        noteId,
        authorMembershipId: viewer.membershipId,
        authorName,
        excerpt: input.body.slice(0, EXCERPT),
      }),
    });
    this.logger.log(
      { tenantId: viewer.tenantId, noteId: note.id, mentions: notified.length },
      'Note added',
    );
    await this.events.publish({
      type: 'note.created',
      tenantId: viewer.tenantId,
      conversationId,
      noteId: note.id,
    });
    for (const n of notified) {
      await this.events.publish({
        type: 'notification.created',
        tenantId: viewer.tenantId,
        conversationId,
        membershipId: n.membershipId,
        notificationId: n.notificationId,
        notificationType: 'mention',
      });
    }
    await this.notifications.queuePush(viewer.tenantId, delivery.push, 'mention', {
      conversationId,
      authorName,
      contactName: conversation.contactName ?? undefined,
      channelType: conversation.channelType,
    });
    const allNames = new Map([
      ...names,
      ...mentioned.map((m) => [m.membershipId, m.name] as const),
    ]);
    return toNote(note, allNames);
  }
}

function toNote(row: NoteRow, names: Map<string, string>): Note {
  return {
    id: row.id,
    conversationId: row.conversationId,
    author: {
      membershipId: row.authorMembershipId,
      name: names.get(row.authorMembershipId) ?? FORMER_MEMBER,
    },
    body: row.body,
    mentions: row.mentions.map((id) => ({
      membershipId: id,
      name: names.get(id) ?? FORMER_MEMBER,
    })),
    createdAt: row.createdAt.toISOString(),
  };
}
