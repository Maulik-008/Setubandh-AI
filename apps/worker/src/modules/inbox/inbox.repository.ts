import { Injectable } from '@nestjs/common';
import {
  and,
  attachments,
  channels,
  contactIdentities,
  contacts,
  conversations,
  desc,
  eq,
  messageExternalIds,
  messages,
  ne,
  sql,
  type TenantTx,
} from '@setubandh/db';
import {
  countsAsUnread,
  isMediaContent,
  messagePreview,
  nextMessageStatus,
  type MessageStatus,
  type NormalisedEvent,
} from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';

type MessageEvent = Extract<NormalisedEvent, { kind: 'message' }>;
type StatusEvent = Extract<NormalisedEvent, { kind: 'status' }>;

export interface StoredMessage {
  messageId: string;
  conversationId: string;
  attachmentId: string | null;
}

export type MessageOutcome =
  ({ result: 'stored' } & StoredMessage) | { result: 'duplicate' } | { result: 'no_channel' };

export type StatusOutcome =
  | { result: 'applied'; messageId: string; conversationId: string; status: MessageStatus }
  | { result: 'stale' | 'missing' | 'no_channel' };

const WINDOW_MS = 24 * 3600 * 1000;

/**
 * Writes inbound WhatsApp events into the inbox tables (M1-18). Every method runs inside the
 * caller's `withTenant` transaction (rule 1), so RLS scopes it and a failure rolls back the
 * whole delivery. Idempotent: `message_external_ids` makes a redelivered message a no-op.
 */
@Injectable()
export class InboxRepository {
  /** The WhatsApp channel of this workspace that owns the phone number id. */
  async channelFor(tx: TenantTx, phoneNumberId: string | null): Promise<string | null> {
    if (!phoneNumberId) return null;
    const [row] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.type, 'whatsapp'), eq(channels.externalId, phoneNumberId)))
      .limit(1);
    return row?.id ?? null;
  }

  async storeInbound(
    tx: TenantTx,
    tenantId: string,
    channelId: string,
    event: MessageEvent,
  ): Promise<MessageOutcome> {
    // One customer at a time per channel: concurrent deliveries for the same wa_id wait here, so
    // they never create two contacts or two open conversations (M1-18 spec, Concurrency).
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`inbox:${channelId}`}), hashtext(${event.from}))`,
    );

    const messageId = uuidv7();
    const createdAt = new Date();
    const claimed = await tx
      .insert(messageExternalIds)
      .values({
        tenantId,
        channelId,
        externalId: event.externalId,
        messageId,
        messageCreatedAt: createdAt,
      })
      .onConflictDoNothing()
      .returning({ messageId: messageExternalIds.messageId });
    if (claimed.length === 0) return { result: 'duplicate' };

    const contactId = await this.findOrCreateContact(tx, tenantId, channelId, event);
    const sentAt = new Date(event.timestamp);
    const { id: conversationId, threadAt } = await this.findOrCreateConversation(
      tx,
      tenantId,
      channelId,
      contactId,
      sentAt,
      countsAsUnread(event.content),
    );

    await tx.insert(messages).values({
      id: messageId,
      tenantId,
      conversationId,
      channelId,
      direction: 'in',
      senderType: 'contact',
      type: event.content.type,
      content: event.content,
      externalId: event.externalId,
      replyToExternalId: event.replyToExternalId,
      sentAt: threadAt,
      createdAt,
    });

    let attachmentId: string | null = null;
    if (isMediaContent(event.content)) {
      attachmentId = uuidv7();
      const { media } = event.content;
      await tx.insert(attachments).values({
        id: attachmentId,
        tenantId,
        messageId,
        messageCreatedAt: createdAt,
        channelId,
        kind: event.content.type,
        mime: media.mime,
        externalMediaId: media.id,
        sha256: media.sha256,
        filename: event.content.type === 'document' ? event.content.filename : null,
      });
    }

    // Out-of-order deliveries never move the conversation back in time (requirements §10.4).
    const windowEnd = new Date(sentAt.getTime() + WINDOW_MS);
    await tx
      .update(conversations)
      .set({
        lastInboundAt: sql`GREATEST(COALESCE(${conversations.lastInboundAt}, ${sentAt}), ${sentAt})`,
        lastActivityAt: sql`GREATEST(${conversations.lastActivityAt}, ${threadAt})`,
        windowExpiresAt: sql`GREATEST(COALESCE(${conversations.windowExpiresAt}, ${windowEnd}), ${windowEnd})`,
        lastMessagePreview: sql`CASE WHEN ${threadAt} >= ${conversations.lastActivityAt}
          THEN ${messagePreview(event.content)} ELSE ${conversations.lastMessagePreview} END`,
        unreadCount: sql`${conversations.unreadCount} + ${countsAsUnread(event.content) ? 1 : 0}`,
        updatedAt: sql`now()`,
      })
      .where(eq(conversations.id, conversationId));

    return { result: 'stored', messageId, conversationId, attachmentId };
  }

  async applyStatus(tx: TenantTx, channelId: string, event: StatusEvent): Promise<StatusOutcome> {
    const [ref] = await tx
      .select({
        messageId: messageExternalIds.messageId,
        createdAt: messageExternalIds.messageCreatedAt,
      })
      .from(messageExternalIds)
      .where(
        and(
          eq(messageExternalIds.channelId, channelId),
          eq(messageExternalIds.externalId, event.externalId),
        ),
      )
      .limit(1);
    if (!ref) return { result: 'missing' };

    // created_at is the partition key: naming it reads one partition, and FOR UPDATE orders
    // concurrent statuses for the same message.
    const where = and(eq(messages.id, ref.messageId), eq(messages.createdAt, ref.createdAt));
    const [current] = await tx
      .select({ status: messages.status, conversationId: messages.conversationId })
      .from(messages)
      .where(where)
      .for('update')
      .limit(1);
    if (!current) return { result: 'missing' };

    const next = nextMessageStatus(current.status, event.status);
    if (!next) return { result: 'stale' };
    await tx
      .update(messages)
      .set({
        status: next,
        errorCode: next === 'failed' && event.error ? String(event.error.code) : null,
        errorText: next === 'failed' && event.error ? event.error.message : null,
        updatedAt: sql`now()`,
      })
      .where(where);
    return {
      result: 'applied',
      messageId: ref.messageId,
      conversationId: current.conversationId,
      status: next,
    };
  }

  private async findOrCreateContact(
    tx: TenantTx,
    tenantId: string,
    channelId: string,
    event: MessageEvent,
  ): Promise<string> {
    const [identity] = await tx
      .select({
        id: contactIdentities.id,
        contactId: contactIdentities.contactId,
        profileName: sql<string | null>`${contactIdentities.profile}->>'name'`,
      })
      .from(contactIdentities)
      .where(
        and(
          eq(contactIdentities.channelId, channelId),
          eq(contactIdentities.externalId, event.from),
        ),
      )
      .limit(1);

    if (identity) {
      if (event.profileName && event.profileName !== identity.profileName) {
        await tx
          .update(contactIdentities)
          .set({ profile: { name: event.profileName }, updatedAt: sql`now()` })
          .where(eq(contactIdentities.id, identity.id));
        // A name an agent edited is kept (M1-18 spec).
        await tx
          .update(contacts)
          .set({ name: event.profileName, updatedAt: sql`now()` })
          .where(and(eq(contacts.id, identity.contactId), eq(contacts.nameEdited, false)));
      }
      return identity.contactId;
    }

    const contactId = uuidv7();
    const phone = `+${event.from}`;
    await tx
      .insert(contacts)
      .values({ id: contactId, tenantId, name: event.profileName ?? phone, phoneE164: phone });
    await tx.insert(contactIdentities).values({
      tenantId,
      contactId,
      channelType: 'whatsapp',
      channelId,
      externalId: event.from,
      profile: { name: event.profileName },
    });
    return contactId;
  }

  /**
   * The contact's unresolved conversation on this channel; else the latest resolved one, reopened
   * (M1-23: a new customer message reopens it, with a system event, keeping its assignee); else a
   * new one. A reaction lands in the resolved conversation without reopening it.
   *
   * `threadAt` is where the message sits in the thread. Meta's timestamps are whole seconds, so a
   * message that arrives just after a resolve can carry an earlier time; a reopening message is
   * then placed just after the resolve so the thread reads "resolved, reopened, message". The
   * 24-hour window still uses Meta's time.
   */
  private async findOrCreateConversation(
    tx: TenantTx,
    tenantId: string,
    channelId: string,
    contactId: string,
    sentAt: Date,
    reopens: boolean,
  ): Promise<{ id: string; threadAt: Date }> {
    const [open] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.channelId, channelId),
          eq(conversations.contactId, contactId),
          ne(conversations.status, 'resolved'),
        ),
      )
      .limit(1);
    if (open) return { id: open.id, threadAt: sentAt };

    const [resolved] = await tx
      .select({ id: conversations.id, resolvedAt: conversations.resolvedAt })
      .from(conversations)
      .where(and(eq(conversations.channelId, channelId), eq(conversations.contactId, contactId)))
      .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
      .limit(1);
    if (resolved) {
      if (reopens) {
        await tx
          .update(conversations)
          .set({ status: 'open', resolvedAt: null, updatedAt: sql`now()` })
          .where(eq(conversations.id, resolved.id));
        // Just before the message, so the thread reads "Reopened", then what the customer wrote.
        const resolvedAt = resolved.resolvedAt?.getTime() ?? 0;
        const threadAt = new Date(Math.max(sentAt.getTime(), resolvedAt + 2));
        const at = new Date(threadAt.getTime() - 1);
        await tx.insert(messages).values({
          id: uuidv7(),
          tenantId,
          conversationId: resolved.id,
          channelId,
          direction: 'out',
          senderType: 'system',
          type: 'system',
          content: { type: 'system', event: 'reopened', actorName: null, assigneeName: null },
          status: null,
          sentAt: at,
          createdAt: new Date(),
        });
        return { id: resolved.id, threadAt };
      }
      return { id: resolved.id, threadAt: sentAt };
    }

    const id = uuidv7();
    await tx.insert(conversations).values({
      id,
      tenantId,
      channelId,
      contactId,
      source: 'dm',
      lastActivityAt: sentAt,
    });
    return { id, threadAt: sentAt };
  }
}
