import { Injectable } from '@nestjs/common';
import type { Permission } from '@setubandh/shared';
import { ConversationsRepository } from './conversations.repository';
import { canSeeConversation } from './visibility';

/** Conversation visibility for other modules (the realtime gateway, M1-19). */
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
}
