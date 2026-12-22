import { Injectable, Logger } from '@nestjs/common';
import {
  AppError,
  CONTACT_CONVERSATIONS_MAX,
  type ChannelType,
  type ContactIdentity,
  type ContactResponse,
  type UpdateContactRequest,
} from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { InboxAccessService, type InboxViewer } from '../inbox';
import { ContactsRepository } from './contacts.repository';

/** At most this many of a contact's conversations are told about an edit (newest first). */
const EVENT_FAN_OUT_MAX = 200;

/** How the contact is known on a channel, in the words the panel shows. */
export function identityValue(
  channelType: ChannelType,
  externalId: string,
  profile: { name?: string | null; username?: string | null },
): string | null {
  switch (channelType) {
    case 'whatsapp':
      return `+${externalId.replace(/^\+/, '')}`;
    case 'instagram':
      return profile.username ? `@${profile.username}` : (profile.name ?? null);
    case 'messenger':
      return profile.name ?? null;
  }
}

/**
 * The contact panel (M1-27; plan §4.4, FR-INBOX-48). A member sees a contact only through a
 * conversation they may see; otherwise it is not found. Logs carry ids, never names or tags.
 */
@Injectable()
export class ContactsService {
  private readonly logger = new Logger(ContactsService.name);

  constructor(
    private readonly repo: ContactsRepository,
    private readonly inbox: InboxAccessService,
    private readonly events: AppEventsPublisher,
  ) {}

  async get(viewer: InboxViewer, contactId: string): Promise<ContactResponse> {
    const conversations = await this.inbox.contactConversations(
      viewer,
      contactId,
      CONTACT_CONVERSATIONS_MAX,
    );
    if (conversations.length === 0) throw new AppError('NOT_FOUND');
    const contact = await this.repo.find(viewer.tenantId, viewer.userId, contactId);
    if (!contact) throw new AppError('NOT_FOUND');
    return {
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      tags: contact.tags,
      firstSeenAt: contact.createdAt.toISOString(),
      identities: contact.identities.map((i): ContactIdentity => ({
        channelType: i.channelType,
        channelName: i.channelName,
        value: identityValue(i.channelType, i.externalId, i.profile),
      })),
      conversations: conversations.map((c) => ({
        id: c.id,
        status: c.status,
        channel: { id: c.channelId, type: c.channelType, name: c.channelName },
        lastActivityAt: c.lastActivityAt.toISOString(),
        lastMessagePreview: c.lastMessagePreview,
      })),
    };
  }

  async update(
    viewer: InboxViewer,
    contactId: string,
    body: UpdateContactRequest,
  ): Promise<ContactResponse> {
    // The same visibility rule as reading: an edit needs a conversation the member may see.
    await this.get(viewer, contactId);
    const saved = await this.repo.update(viewer.tenantId, viewer.userId, contactId, body);
    if (!saved) throw new AppError('NOT_FOUND');
    this.logger.log(
      { tenantId: viewer.tenantId, contactId, fields: Object.keys(body) },
      'Contact edited',
    );
    // Every list row and thread header showing the contact refreshes; the existing audience
    // rules decide who hears about each conversation (no contact ids leave the workspace rooms).
    const ids = await this.inbox.contactConversationIds(
      viewer.tenantId,
      contactId,
      EVENT_FAN_OUT_MAX,
    );
    for (const conversationId of ids) {
      await this.events.publish({
        type: 'conversation.changed',
        tenantId: viewer.tenantId,
        conversationId,
      });
    }
    return this.get(viewer, contactId);
  }
}
