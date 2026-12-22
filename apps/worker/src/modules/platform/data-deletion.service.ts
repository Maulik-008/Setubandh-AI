import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  and,
  attachments,
  auditLogs,
  channelRoutes,
  contactIdentities,
  contacts,
  conversations,
  dataDeletionRequests,
  eq,
  inArray,
  isNotNull,
  messageExternalIds,
  messageIdempotencyKeys,
  messages,
  notifications,
  sql,
  type Database,
} from '@setubandh/db';
import { DATABASE } from '../../core/database';
import { ObjectStorage } from '../../core/storage';

/** Channels whose customer IDs are Meta app-scoped IDs (M1-25). WhatsApp numbers never match. */
const SCOPED_CHANNEL_TYPES = ['messenger', 'instagram'] as const;
const SCOPED_ROUTE_TYPES = ['fb_page', 'ig_account'] as const;

export interface DataDeletionResult {
  status: 'completed' | 'skipped';
  contactsDeleted: number;
}

/**
 * Meta data deletion (M1-32; requirements §5.5, plan P10-02): removes every contact whose
 * Messenger or Instagram identity is the person's app-scoped ID, in every workspace, with their
 * conversations, messages, notes, media and notifications; scrubs stored webhook payloads that
 * carry the ID; then completes the request and forgets the ID. Safe to run again: a completed
 * request is skipped and each step finds nothing the second time. Logs carry ids only (rule 7).
 */
@Injectable()
export class DataDeletionService {
  private readonly logger = new Logger(DataDeletionService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly storage: ObjectStorage,
  ) {}

  async process(requestId: string): Promise<DataDeletionResult> {
    const [request] = await this.db.platform
      .select({ status: dataDeletionRequests.status, scopedId: dataDeletionRequests.scopedId })
      .from(dataDeletionRequests)
      .where(eq(dataDeletionRequests.id, requestId));
    if (!request || request.status === 'completed' || !request.scopedId) {
      return { status: 'skipped', contactsDeleted: 0 };
    }
    const scopedId = request.scopedId;

    // Ids only cross workspaces here (rule 1): the deleting runs inside withTenant.
    const tenantRows = await this.db.platform
      .selectDistinct({ tenantId: channelRoutes.tenantId })
      .from(channelRoutes)
      .where(inArray(channelRoutes.externalType, [...SCOPED_ROUTE_TYPES]));

    let contactsDeleted = 0;
    for (const { tenantId } of tenantRows) {
      contactsDeleted += await this.deleteInTenant(tenantId, requestId, scopedId);
    }

    const scrubbed = await this.scrubWebhookEvents(scopedId);
    await this.db.platform
      .update(dataDeletionRequests)
      .set({ status: 'completed', completedAt: new Date(), scopedId: null, contactsDeleted })
      .where(eq(dataDeletionRequests.id, requestId));
    this.logger.log(
      { requestId, workspaces: tenantRows.length, contactsDeleted, scrubbed },
      'Data deletion request completed',
    );
    return { status: 'completed', contactsDeleted };
  }

  private async deleteInTenant(
    tenantId: string,
    requestId: string,
    scopedId: string,
  ): Promise<number> {
    const contactIds = (
      await this.db.withTenant(tenantId, null, (tx) =>
        tx
          .selectDistinct({ contactId: contactIdentities.contactId })
          .from(contactIdentities)
          .where(
            and(
              eq(contactIdentities.externalId, scopedId),
              inArray(contactIdentities.channelType, [...SCOPED_CHANNEL_TYPES]),
            ),
          ),
      )
    ).map((r) => r.contactId);
    if (contactIds.length === 0) return 0;

    const conversationIds = (
      await this.db.withTenant(tenantId, null, (tx) =>
        tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(inArray(conversations.contactId, contactIds)),
      )
    ).map((r) => r.id);

    // Stored media first: once the rows are gone nothing points at the objects any more.
    if (conversationIds.length > 0) {
      const keys = await this.db.withTenant(tenantId, null, (tx) =>
        tx
          .select({ key: attachments.storageKey })
          .from(attachments)
          .innerJoin(messages, eq(messages.id, attachments.messageId))
          .where(
            and(
              inArray(messages.conversationId, conversationIds),
              isNotNull(attachments.storageKey),
            ),
          ),
      );
      await this.storage.delete(
        tenantId,
        keys.map((k) => k.key!),
      );
    }

    await this.db.withTenant(tenantId, null, async (tx) => {
      if (conversationIds.length > 0) {
        const messageIds = tx
          .select({ id: messages.id })
          .from(messages)
          .where(inArray(messages.conversationId, conversationIds));
        await tx.delete(attachments).where(inArray(attachments.messageId, messageIds));
        await tx
          .delete(messageExternalIds)
          .where(inArray(messageExternalIds.messageId, messageIds));
        await tx
          .delete(messageIdempotencyKeys)
          .where(inArray(messageIdempotencyKeys.messageId, messageIds));
        await tx
          .delete(notifications)
          .where(inArray(sql`${notifications.data}->>'conversationId'`, conversationIds));
      }
      // Cascades to identities, conversations, messages and notes.
      await tx.delete(contacts).where(inArray(contacts.id, contactIds));
      await tx.insert(auditLogs).values({
        tenantId,
        actorType: 'system',
        actorId: null,
        action: 'contact.deleted_by_request',
        targetType: 'data_deletion_request',
        targetId: requestId,
        metadata: { contacts: contactIds.length, conversations: conversationIds.length },
      });
    });
    return contactIds.length;
  }

  /** Stored Messenger and Instagram deliveries that name the person lose their payload. */
  private async scrubWebhookEvents(scopedId: string): Promise<number> {
    const quoted = JSON.stringify(scopedId);
    const { rowCount } = await this.db.platform.execute(
      sql`UPDATE webhook_events
          SET payload = '{"scrubbed": true}'::jsonb, error = 'scrubbed',
              processed_at = COALESCE(processed_at, now())
          WHERE source = 'meta'
            AND payload->>'object' IN ('page', 'instagram')
            AND strpos(payload::text, ${quoted}) > 0`,
    );
    return rowCount ?? 0;
  }
}
