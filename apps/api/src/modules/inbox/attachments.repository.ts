import { Inject, Injectable } from '@nestjs/common';
import { and, attachments, conversations, eq, messages, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

/** Inbox reads for the API (M1-18). Tenant data: every query runs inside withTenant (rule 1). */
@Injectable()
export class AttachmentsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The attachment with the assignee of its conversation, for the visibility check. */
  async findWithConversation(tenantId: string, userId: string, attachmentId: string) {
    const [row] = await this.db.withTenant(tenantId, userId, (tx) =>
      tx
        .select({
          kind: attachments.kind,
          status: attachments.status,
          mime: attachments.mime,
          sizeBytes: attachments.sizeBytes,
          storageKey: attachments.storageKey,
          filename: attachments.filename,
          assigneeMembershipId: conversations.assigneeMembershipId,
        })
        .from(attachments)
        .innerJoin(
          messages,
          and(
            eq(messages.id, attachments.messageId),
            eq(messages.createdAt, attachments.messageCreatedAt),
          ),
        )
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(eq(attachments.id, attachmentId))
        .limit(1),
    );
    return row;
  }
}
