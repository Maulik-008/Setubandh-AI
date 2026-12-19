import { Inject, Injectable } from '@nestjs/common';
import { conversations, eq, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

/** Conversation reads for access checks (M1-19). Tenant data: withTenant only (rule 1). */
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
}
