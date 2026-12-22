import { Injectable } from '@nestjs/common';
import type { Permission } from '@setubandh/shared';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';
import { canSeeConversation } from './visibility';

/** Conversation visibility for other modules (the realtime gateway, M1-19; contacts, M1-27). */
@Injectable()
export class InboxAccessService {
  constructor(private readonly conversations: ConversationsRepository) {}

  /** The conversation's assignee, or null when it does not exist in this workspace. */
  async conversation(
    tenantId: string,
    conversationId: string,
  ): Promise<{ assigneeMembershipId: string | null } | null> {
    return (await this.conversations.findAssignee(tenantId, conversationId)) ?? null;
  }

  async canSee(
    viewer: { tenantId: string; membershipId: string; permissions: readonly Permission[] },
    conversationId: string,
  ): Promise<boolean> {
    const found = await this.conversation(viewer.tenantId, conversationId);
    return !!found && canSeeConversation(viewer, found);
  }

  /** The contact's conversations the viewer may see, newest first (M1-27). */
  contactConversations(viewer: InboxViewer, contactId: string, limit: number) {
    return this.conversations.contactConversations(viewer, contactId, limit);
  }

  /** Every conversation id of the contact, newest first, for realtime events (M1-27). */
  contactConversationIds(tenantId: string, contactId: string, limit: number) {
    return this.conversations.contactConversationIds(tenantId, contactId, limit);
  }

  /** Conversations waiting for a reply that the viewer may see, oldest wait first (M1-28). */
  waiting(viewer: InboxViewer, limit: number) {
    return this.conversations.waiting(viewer, limit);
  }
}
