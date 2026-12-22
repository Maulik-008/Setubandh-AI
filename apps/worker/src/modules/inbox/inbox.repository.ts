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
  inArray,
  ne,
  sql,
  type TenantTx,
} from '@setubandh/db';
import {
  countsAsUnread,
  isMediaContent,
  messagePreview,
  nextMessageStatus,
  type ChannelType,
  type MessageStatus,
  type MessagingEvent,
  type NormalisedContent,
  type NormalisedEvent,
} from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';

type StatusEvent = Extract<NormalisedEvent, { kind: 'status' }>;
type EchoEvent = Extract<MessagingEvent, { kind: 'echo' }>;

/** A customer message from any channel (WhatsApp, Messenger, Instagram). */
export interface InboundMessage {
  externalId: string;
  /** The customer's id on the channel: wa_id, PSID or IGSID. */
  from: string;
  timestamp: string;
  replyToExternalId: string | null;
  content: NormalisedContent;
}

/** What the channel says about the customer (WhatsApp: in the webhook; M1-25: a Graph lookup). */
export interface SenderProfile {
  name: string | null;
  /** Instagram only. */
  username: string | null;
}

export interface ChannelRef {
  id: string;
  type: ChannelType;
}

/** A contact's name when the channel told us none (M1-25: the profile lookup failed). */
const FALLBACK_NAME: Record<Exclude<ChannelType, 'whatsapp'>, string> = {
  messenger: 'Messenger customer',
  instagram: 'Instagram customer',
};

export interface StoredMessage {
  messageId: string;
  conversationId: string;
  attachmentId: string | null;
  /** The customer wrote it (not an echo of the business's own message): it notifies (M1-29). */
  fromCustomer: boolean;
  /** It created the conversation or reopened a resolved one (M1-29 `new_conversation`). */
  opened: boolean;
}

export type MessageOutcome =
  ({ result: 'stored' } & StoredMessage) | { result: 'duplicate' } | { result: 'no_channel' };

export type EchoOutcome =
  | ({ result: 'stored' } & StoredMessage)
  | { result: 'duplicate' }
  /** No conversation with that customer yet: an echo never starts one. */
  | { result: 'no_conversation' };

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
  /**
   * Channel health (M1-26): records that Meta delivered for these channels. Written at most once
   * a minute per channel, so a busy channel does not rewrite its row on every webhook.
   */
  async touchChannels(tx: TenantTx, ids: ReadonlyArray<string | null>): Promise<void> {
    const list = [...new Set(ids.filter((id): id is string => id !== null))];
    if (list.length === 0) return;
    await tx
      .update(channels)
      .set({ lastWebhookAt: sql`now()` })
      .where(
        and(
          inArray(channels.id, list),
          sql`(${channels.lastWebhookAt} IS NULL OR ${channels.lastWebhookAt} < now() - interval '1 minute')`,
        ),
      );
  }

  /** The WhatsApp channel of this workspace that owns the phone number id. */
  async channelFor(tx: TenantTx, phoneNumberId: string | null): Promise<string | null> {
    return this.channelByAsset(tx, 'whatsapp', phoneNumberId);
  }

  /** The channel of this type whose `external_id` is the asset id (number, Page, Instagram account). */
  async channelByAsset(
    tx: TenantTx,
    type: ChannelType,
    assetId: string | null,
  ): Promise<string | null> {
    if (!assetId) return null;
    const [row] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.type, type), eq(channels.externalId, assetId)))
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * The customers we know nothing about yet on this channel: no identity, or one stored without a
   * name or username (the lookup failed last time). M1-25 looks their profiles up.
   */
  async sendersWithoutProfile(tx: TenantTx, channelId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const known = await tx
      .select({ externalId: contactIdentities.externalId })
      .from(contactIdentities)
      .where(
        and(
          eq(contactIdentities.channelId, channelId),
          inArray(contactIdentities.externalId, ids),
          sql`(${contactIdentities.profile}->>'name' IS NOT NULL OR ${contactIdentities.profile}->>'username' IS NOT NULL)`,
        ),
      );
    const named = new Set(known.map((k) => k.externalId));
    return [...new Set(ids)].filter((id) => !named.has(id));
  }

  async storeInbound(
    tx: TenantTx,
    tenantId: string,
    channel: ChannelRef,
    event: InboundMessage,
    profile: SenderProfile | null,
  ): Promise<MessageOutcome> {
    const channelId = channel.id;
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

    const contactId = await this.findOrCreateContact(tx, tenantId, channel, event.from, profile);
    const sentAt = new Date(event.timestamp);
    const {
      id: conversationId,
      threadAt,
      opened,
    } = await this.findOrCreateConversation(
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

    const attachmentId = await this.insertAttachment(
      tx,
      tenantId,
      channelId,
      messageId,
      createdAt,
      event.content,
    );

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

    return {
      result: 'stored',
      messageId,
      conversationId,
      attachmentId,
      fromCustomer: true,
      opened,
    };
  }

  async applyStatus(
    tx: TenantTx,
    channelId: string,
    event: Pick<StatusEvent, 'externalId' | 'status' | 'error'>,
  ): Promise<StatusOutcome> {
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
        // Only a failure writes these: a note on a sent message (CAPTION_NOT_SENT) stays.
        ...(next === 'failed'
          ? {
              errorCode: event.error ? String(event.error.code) : null,
              errorText: event.error?.message ?? null,
            }
          : {}),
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

  /**
   * A message the Page sent outside this app (M1-25): stored outbound with sender `outside` in the
   * customer's latest conversation on the channel, as `sent`. It never opens or reopens a
   * conversation and never counts as unread. Idempotent through `message_external_ids`.
   */
  async storeEcho(
    tx: TenantTx,
    tenantId: string,
    channelId: string,
    event: EchoEvent,
  ): Promise<EchoOutcome> {
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .innerJoin(
        contactIdentities,
        and(
          eq(contactIdentities.contactId, conversations.contactId),
          eq(contactIdentities.channelId, conversations.channelId),
        ),
      )
      .where(
        and(eq(conversations.channelId, channelId), eq(contactIdentities.externalId, event.to)),
      )
      .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
      .limit(1);
    if (!conversation) return { result: 'no_conversation' };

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

    const sentAt = new Date(event.timestamp);
    await tx.insert(messages).values({
      id: messageId,
      tenantId,
      conversationId: conversation.id,
      channelId,
      direction: 'out',
      senderType: 'outside',
      type: event.content.type,
      content: event.content,
      status: 'sent',
      externalId: event.externalId,
      replyToExternalId: event.replyToExternalId,
      sentAt,
      createdAt,
    });
    const attachmentId = await this.insertAttachment(
      tx,
      tenantId,
      channelId,
      messageId,
      createdAt,
      event.content,
    );
    await tx
      .update(conversations)
      .set({
        lastActivityAt: sql`GREATEST(${conversations.lastActivityAt}, ${sentAt})`,
        lastMessagePreview: sql`CASE WHEN ${sentAt} >= ${conversations.lastActivityAt}
          THEN ${messagePreview(event.content)} ELSE ${conversations.lastMessagePreview} END`,
        updatedAt: sql`now()`,
      })
      .where(eq(conversations.id, conversation.id));
    return {
      result: 'stored',
      messageId,
      conversationId: conversation.id,
      attachmentId,
      fromCustomer: false,
      opened: false,
    };
  }

  /**
   * Whether a reply to this customer is still being sent. An echo of it can arrive before the send
   * records Meta's id, and must not be stored as "Sent outside Orbit" (M1-25).
   */
  async hasSendInFlight(tx: TenantTx, channelId: string, customer: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .innerJoin(
        contactIdentities,
        and(
          eq(contactIdentities.contactId, conversations.contactId),
          eq(contactIdentities.channelId, conversations.channelId),
        ),
      )
      .where(
        and(
          eq(conversations.channelId, channelId),
          eq(contactIdentities.externalId, customer),
          eq(messages.direction, 'out'),
          eq(messages.status, 'queued'),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * Messenger reports reads as a watermark: every message sent to this customer up to that time
   * has been read (M1-25). Returns the messages that moved, for the live ticks.
   */
  async applyReadWatermark(
    tx: TenantTx,
    channelId: string,
    customer: string,
    watermark: Date,
  ): Promise<Extract<StatusOutcome, { result: 'applied' }>[]> {
    const rows = await tx.execute<{ id: string; conversation_id: string }>(sql`
      UPDATE ${messages} m SET status = 'read', updated_at = now()
      FROM ${conversations} c
      JOIN ${contactIdentities} i ON i.contact_id = c.contact_id AND i.channel_id = c.channel_id
      WHERE m.conversation_id = c.id
        AND c.channel_id = ${channelId}
        AND i.external_id = ${customer}
        AND m.direction = 'out'
        AND m.status IN ('sent', 'delivered')
        AND m.sent_at <= ${watermark}
      RETURNING m.id, m.conversation_id`);
    return rows.rows.map((r) => ({
      result: 'applied' as const,
      messageId: r.id,
      conversationId: r.conversation_id,
      status: 'read' as const,
    }));
  }

  private async findOrCreateContact(
    tx: TenantTx,
    tenantId: string,
    channel: ChannelRef,
    from: string,
    profile: SenderProfile | null,
  ): Promise<string> {
    // Instagram customers may have no name, only a username.
    const displayName = profile?.name ?? (profile?.username ? `@${profile.username}` : null);
    const [identity] = await tx
      .select({
        id: contactIdentities.id,
        contactId: contactIdentities.contactId,
        profileName: sql<string | null>`${contactIdentities.profile}->>'name'`,
        username: sql<string | null>`${contactIdentities.profile}->>'username'`,
      })
      .from(contactIdentities)
      .where(
        and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.externalId, from)),
      )
      .limit(1);

    if (identity) {
      const changed =
        (profile?.name != null && profile.name !== identity.profileName) ||
        (profile?.username != null && profile.username !== identity.username);
      if (profile && displayName && changed) {
        await tx
          .update(contactIdentities)
          .set({
            profile: { name: profile.name, username: profile.username },
            updatedAt: sql`now()`,
          })
          .where(eq(contactIdentities.id, identity.id));
        // A name an agent edited is kept (M1-18 spec).
        await tx
          .update(contacts)
          .set({ name: displayName, updatedAt: sql`now()` })
          .where(and(eq(contacts.id, identity.contactId), eq(contacts.nameEdited, false)));
      }
      return identity.contactId;
    }

    const contactId = uuidv7();
    const phone = channel.type === 'whatsapp' ? `+${from}` : null;
    await tx.insert(contacts).values({
      id: contactId,
      tenantId,
      name: displayName ?? phone ?? FALLBACK_NAME[channel.type as Exclude<ChannelType, 'whatsapp'>],
      phoneE164: phone,
    });
    await tx.insert(contactIdentities).values({
      tenantId,
      contactId,
      channelType: channel.type,
      channelId: channel.id,
      externalId: from,
      profile: { name: profile?.name ?? null, username: profile?.username ?? null },
    });
    return contactId;
  }

  /** Media becomes a pending attachment; the media job downloads it after the commit. */
  private async insertAttachment(
    tx: TenantTx,
    tenantId: string,
    channelId: string,
    messageId: string,
    createdAt: Date,
    content: NormalisedContent,
  ): Promise<string | null> {
    if (!isMediaContent(content)) return null;
    const attachmentId = uuidv7();
    await tx.insert(attachments).values({
      id: attachmentId,
      tenantId,
      messageId,
      messageCreatedAt: createdAt,
      channelId,
      kind: content.type,
      mime: content.media.mime,
      externalMediaId: content.media.id,
      sha256: content.media.sha256,
      filename: content.type === 'document' ? content.filename : null,
    });
    return attachmentId;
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
  ): Promise<{ id: string; threadAt: Date; opened: boolean }> {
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
    if (open) return { id: open.id, threadAt: sentAt, opened: false };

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
        return { id: resolved.id, threadAt, opened: true };
      }
      return { id: resolved.id, threadAt: sentAt, opened: false };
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
    return { id, threadAt: sentAt, opened: true };
  }
}
