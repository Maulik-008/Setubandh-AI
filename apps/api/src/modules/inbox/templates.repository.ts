import { Inject, Injectable } from '@nestjs/common';
import { and, asc, conversations, eq, waTemplates, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';
import type { InboxViewer } from './conversations.repository';

/** WhatsApp templates the inbox may send (M1-22). Tenant data: withTenant only (rule 1). */
@Injectable()
export class TemplatesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Approved templates of the conversation's channel, by name then language. */
  approvedFor(viewer: InboxViewer, conversationId: string) {
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          id: waTemplates.id,
          name: waTemplates.name,
          language: waTemplates.language,
          category: waTemplates.category,
          status: waTemplates.status,
          components: waTemplates.components,
        })
        .from(waTemplates)
        .innerJoin(conversations, eq(conversations.channelId, waTemplates.channelId))
        .where(and(eq(conversations.id, conversationId), eq(waTemplates.status, 'APPROVED')))
        .orderBy(asc(waTemplates.name), asc(waTemplates.language)),
    );
  }

  async find(viewer: InboxViewer, templateId: string) {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          id: waTemplates.id,
          channelId: waTemplates.channelId,
          name: waTemplates.name,
          language: waTemplates.language,
          status: waTemplates.status,
          components: waTemplates.components,
        })
        .from(waTemplates)
        .where(eq(waTemplates.id, templateId))
        .limit(1),
    );
    return row;
  }
}
