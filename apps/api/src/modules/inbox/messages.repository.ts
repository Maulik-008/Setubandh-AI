import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  attachments,
  channels,
  conversations,
  eq,
  isNull,
  lt,
  messageIdempotencyKeys,
  messages,
  sql,
  type Database,
} from '@setubandh/db';
import { messagePreview, type NormalisedContent } from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';
import { DATABASE } from '../../core/database';
import type { InboxViewer } from './conversations.repository';
import { systemMessage } from './ownership.repository';

export interface OutboundFile {
  storageKey: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  kind: 'image' | 'video' | 'audio' | 'document';
}

export interface StoredOutbound {
  messageId: string;
  createdAt: Date;
  /** True when the key was used before: nothing new was stored or queued. */
  replayed: boolean;
  /** On a replay: the message still waits to be sent, so its job is queued again. */
  isQueued?: boolean;
  /** True when this reply assigned the conversation to its sender (M1-23). */
  assigned?: boolean;
}

const KEY_TTL = sql`interval '24 hours'`;

/** Outbound message writes (M1-21). Tenant data: withTenant only (rule 1). */
@Injectable()
export class MessagesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The channel a reply goes out on, and whether it can send. */
  async channelOf(viewer: InboxViewer, conversationId: string) {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({ channelId: channels.id, channelStatus: channels.status })
        .from(conversations)
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(eq(conversations.id, conversationId))
        .limit(1),
    );
    return row;
  }

  /**
   * Stores a queued agent message (and its file as a ready attachment) and moves the conversation's
   * activity, in one transaction with its idempotency key. A key used in the last 24 hours returns
   * the first message instead.
   */
  storeOutbound(
    viewer: InboxViewer,
    input: {
      conversationId: string;
      channelId: string;
      key: string;
      content: NormalisedContent;
      file?: OutboundFile;
      /** "Assign to me when I reply" (M1-23): set when the setting is on; the sender's name. */
      assignToSender?: { name: string };
    },
  ): Promise<StoredOutbound> {
    const messageId = uuidv7();
    const createdAt = new Date();
    return this.db.withTenant(viewer.tenantId, viewer.userId, async (tx) => {
      // Keys older than a day no longer count (§12.1); the member's own old keys go first.
      await tx
        .delete(messageIdempotencyKeys)
        .where(
          and(
            eq(messageIdempotencyKeys.membershipId, viewer.membershipId),
            lt(messageIdempotencyKeys.createdAt, sql`now() - ${KEY_TTL}`),
          ),
        );
      const claimed = await tx
        .insert(messageIdempotencyKeys)
        .values({
          tenantId: viewer.tenantId,
          membershipId: viewer.membershipId,
          key: input.key,
          messageId,
          messageCreatedAt: createdAt,
        })
        .onConflictDoNothing()
        .returning({ messageId: messageIdempotencyKeys.messageId });
      if (claimed.length === 0) {
        const [first] = await tx
          .select({
            messageId: messageIdempotencyKeys.messageId,
            createdAt: messageIdempotencyKeys.messageCreatedAt,
            status: messages.status,
          })
          .from(messageIdempotencyKeys)
          .leftJoin(
            messages,
            and(
              eq(messages.id, messageIdempotencyKeys.messageId),
              eq(messages.createdAt, messageIdempotencyKeys.messageCreatedAt),
            ),
          )
          .where(
            and(
              eq(messageIdempotencyKeys.membershipId, viewer.membershipId),
              eq(messageIdempotencyKeys.key, input.key),
            ),
          )
          .limit(1);
        return {
          messageId: first!.messageId,
          createdAt: first!.createdAt,
          replayed: true,
          isQueued: first!.status === 'queued',
        };
      }

      await tx.insert(messages).values({
        id: messageId,
        tenantId: viewer.tenantId,
        conversationId: input.conversationId,
        channelId: input.channelId,
        direction: 'out',
        senderType: 'agent',
        senderMembershipId: viewer.membershipId,
        type: input.content.type,
        content: input.content,
        status: 'queued',
        sentAt: createdAt,
        createdAt,
        updatedAt: createdAt,
      });
      if (input.file) {
        await tx.insert(attachments).values({
          tenantId: viewer.tenantId,
          messageId,
          messageCreatedAt: createdAt,
          channelId: input.channelId,
          kind: input.file.kind,
          mime: input.file.mime,
          sizeBytes: input.file.sizeBytes,
          storageKey: input.file.storageKey,
          filename: input.file.filename,
          status: 'ready',
        });
      }
      await tx
        .update(conversations)
        .set({
          lastActivityAt: createdAt,
          lastOutboundAt: createdAt,
          lastMessagePreview: messagePreview(input.content),
          updatedAt: sql`now()`,
        })
        .where(eq(conversations.id, input.conversationId));
      let assigned = false;
      if (input.assignToSender) {
        // Only while nobody owns it: a reply never takes a conversation from a teammate.
        const taken = await tx
          .update(conversations)
          .set({ assigneeMembershipId: viewer.membershipId })
          .where(
            and(
              eq(conversations.id, input.conversationId),
              isNull(conversations.assigneeMembershipId),
            ),
          )
          .returning({ id: conversations.id });
        if (taken.length > 0) {
          assigned = true;
          const name = input.assignToSender.name;
          // Just before the reply, so the thread reads "took the conversation", then the reply.
          await tx
            .insert(messages)
            .values(
              systemMessage(
                viewer,
                input.conversationId,
                input.channelId,
                { type: 'system', event: 'assigned', actorName: name, assigneeName: name },
                new Date(createdAt.getTime() - 1),
              ),
            );
        }
      }
      return { messageId, createdAt, replayed: false, assigned };
    });
  }

  /** The content of a failed outbound message of this conversation, to check before a retry. */
  async failedContent(viewer: InboxViewer, conversationId: string, messageId: string) {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({ content: messages.content })
        .from(messages)
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.conversationId, conversationId),
            eq(messages.direction, 'out'),
            eq(messages.status, 'failed'),
          ),
        )
        .limit(1),
    );
    return row?.content;
  }

  /**
   * Puts a failed outbound message back in the queue state. Undefined when it is not a failed
   * outbound message of this conversation.
   */
  async requeue(viewer: InboxViewer, conversationId: string, messageId: string) {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .update(messages)
        .set({ status: 'queued', errorCode: null, errorText: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.conversationId, conversationId),
            eq(messages.direction, 'out'),
            eq(messages.status, 'failed'),
          ),
        )
        .returning({ createdAt: messages.createdAt }),
    );
    return row;
  }

  /** A stored message that could not be queued: failed, with Retry, unless it moved on already. */
  async markNotQueued(viewer: InboxViewer, conversationId: string, messageId: string) {
    await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .update(messages)
        .set({
          status: 'failed',
          errorCode: 'not_queued',
          errorText: 'Something went wrong on our side. Try again.',
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.conversationId, conversationId),
            eq(messages.direction, 'out'),
            eq(messages.status, 'queued'),
          ),
        ),
    );
  }
}
