import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import {
  ChannelSendError,
  GraphClient,
  messagingErrorMapping,
  MetaMessagingSender,
  openPageCredentials,
  openWhatsappCredentials,
  sendFailureReason,
  toChannelSendError,
  WhatsAppSender,
  type SecretBox,
} from '@setubandh/channels';
import {
  and,
  attachments,
  channels,
  contactIdentities,
  conversations,
  eq,
  lt,
  messageExternalIds,
  messages,
  sql,
  waTemplates,
  type Database,
  type MessengerChannelMeta,
} from '@setubandh/db';
import {
  CAPTION_NOT_SENT,
  MESSAGE_SEND_JOB,
  messageSendJobSchema,
  OUTBOUND_QUEUE,
  templatePlaceholders,
  type MessageSendJob,
} from '@setubandh/shared';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { DATABASE } from '../../core/database';
import { AppEvents } from '../../core/events';
import { ObjectStorage } from '../../core/storage';
import { ChannelHealthService, TenantStatusService } from '../platform';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';
import { WorkerMetrics } from '../../core/metrics';

/** How often, and for how long, a reply waits for an earlier one in its conversation. */
const ORDER_CHECK_MS = 250;
export const ORDER_MAX_WAIT_MS = 10_000;

export type MessageSendOutcome =
  | { status: 'sent'; externalId: string }
  | { status: 'failed'; code: string }
  | { status: 'skipped'; reason: 'missing' | 'not_queued' };

type LoadedMessage = NonNullable<Awaited<ReturnType<MessageSendProcessor['load']>>>;
type SendableMedia = Extract<
  LoadedMessage['content'],
  { type: 'image' | 'video' | 'audio' | 'document' }
>;
const isSendableMedia = (content: LoadedMessage['content']): content is SendableMedia =>
  ['image', 'video', 'audio', 'document'].includes(content.type);

/** Messenger and Instagram have no captions: the text goes out as its own message after the file. */
const followUpCaption = (row: LoadedMessage): string | null =>
  row.channelType !== 'whatsapp' && isSendableMedia(row.content) && 'caption' in row.content
    ? (row.content.caption ?? null)
    : null;

interface Failure {
  code: string;
  text: string;
  needsAttention: boolean;
  /** Meta's error table says another attempt may work, and this was not the last one. */
  retry: boolean;
}

/** A send that cannot succeed by retrying, with the reason shown under the message. */
class FinalFailure extends Error {
  constructor(
    readonly code: string,
    readonly text: string,
  ) {
    super(code);
  }
}

/**
 * `message.send` (M1-21): sends a queued agent message through the channel, then records the
 * channel's message id (so status webhooks find it) and moves it to `sent`. A refused send is
 * retried as Meta's error table says (§10.5), then marked `failed` with the reason in plain words.
 * Idempotent: only a `queued` message is sent, and once the channel accepted it, a retry of the job
 * only records it. Logs carry ids only (rule 7).
 *
 * Many run at once, so one slow answer from Meta does not hold up every workspace. Within a
 * conversation a reply waits while an earlier one is still on its way, so they arrive in order.
 */
@Processor(OUTBOUND_QUEUE, { concurrency: 10 })
export class MessageSendProcessor extends WorkerHost {
  private readonly logger = new Logger(MessageSendProcessor.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    private readonly storage: ObjectStorage,
    private readonly events: AppEvents,
    private readonly health: ChannelHealthService,
    private readonly tenantStatus: TenantStatusService,
    private readonly metrics: WorkerMetrics,
  ) {
    super();
  }

  async process(job: Job, token?: string): Promise<MessageSendOutcome> {
    if (job.name !== MESSAGE_SEND_JOB) throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const parsed = messageSendJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid message.send job');
    const data = parsed.data;
    const createdAt = new Date(data.messageCreatedAt);

    const row = await this.load(data, createdAt);
    if (!row) return { status: 'skipped', reason: 'missing' };
    if (row.status !== 'queued') return { status: 'skipped', reason: 'not_queued' };

    let sent = data.sent;
    if (!sent && (await this.isBehindEarlier(job, data, createdAt, row.conversationId))) {
      // Not an attempt: BullMQ puts the job back and does not count it.
      await job.moveToDelayed(Date.now() + ORDER_CHECK_MS, token);
      throw new DelayedError();
    }
    if (!sent) {
      try {
        const { externalId } = await this.send(data, row);
        sent = { externalId, captionDone: false, captionError: null };
      } catch (error) {
        const failure = this.classify(error, job, row.channelType);
        if (failure.retry) return this.retryLater(job, data, error);
        await this.markFailed(data, createdAt, failure.code, failure.text);
        await this.publish(data, row.conversationId, 'failed');
        this.logger.warn(
          { jobId: job.id, tenantId: data.tenantId, messageId: data.messageId, code: failure.code },
          'Message failed',
        );
        await this.flagChannel(data, row, failure);
        return { status: 'failed', code: failure.code };
      }
    }

    // The customer has the message now. Whatever goes wrong below must not send it again.
    const caption = followUpCaption(row);
    if (caption && !sent.captionDone) {
      const remembered = data.sent !== undefined || (await this.remember(job, data, sent));
      let captionError: string | null = null;
      try {
        await this.messagingSender(row).sendText(row.recipient!, caption);
      } catch (error) {
        const failure = this.classify(error, job, row.channelType);
        if (failure.retry && remembered) return this.retryLater(job, data, error);
        captionError = `The file was sent, but the text with it was not. ${failure.text}`;
        await this.flagChannel(data, row, failure);
      }
      sent = { ...sent, captionDone: true, captionError };
    }

    try {
      await this.markSent(data, createdAt, row.channelId, sent.externalId, sent.captionError);
    } catch (error) {
      // The database is away: the next attempt only has to record the send.
      await this.remember(job, data, sent);
      throw error;
    }
    await this.publish(data, row.conversationId, 'sent');
    this.logger.log(
      { jobId: job.id, tenantId: data.tenantId, messageId: data.messageId },
      'Message sent',
    );
    return { status: 'sent', externalId: sent.externalId };
  }

  /**
   * An earlier reply in the conversation is still queued. Only for a while: one that keeps being
   * retried, or lost its job, must not block the conversation.
   */
  private async isBehindEarlier(
    job: Job,
    data: MessageSendJob,
    createdAt: Date,
    conversationId: string,
  ): Promise<boolean> {
    if (!(Date.now() - job.timestamp < ORDER_MAX_WAIT_MS)) return false;
    const earlier = await this.db.withTenant(data.tenantId, null, (tx) =>
      tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            eq(messages.direction, 'out'),
            eq(messages.status, 'queued'),
            lt(messages.createdAt, createdAt),
          ),
        )
        .limit(1),
    );
    return earlier.length > 0;
  }

  /** Checks what can stop a send for good, then sends through the channel. */
  private async send(data: MessageSendJob, row: LoadedMessage): Promise<{ externalId: string }> {
    // Admin lite (M1-30): a send queued before the workspace was suspended fails here.
    if (await this.tenantStatus.isSuspended(data.tenantId)) {
      throw new FinalFailure(
        'workspace_suspended',
        'This workspace is suspended, so messages cannot be sent.',
      );
    }
    if (row.channelStatus === 'disconnected') {
      throw new FinalFailure(
        'channel_disconnected',
        'The channel was disconnected. Reconnect it in Settings › Channels, then send again.',
      );
    }
    if (!row.recipient) {
      throw new FinalFailure(
        'no_recipient',
        'This customer has no address on this channel to reply to.',
      );
    }
    return row.channelType === 'whatsapp'
      ? this.sendWhatsApp(data, row)
      : this.sendMessaging(data, row);
  }

  private retryLater(job: Job, data: MessageSendJob, error: unknown): never {
    this.logger.warn(
      {
        jobId: job.id,
        tenantId: data.tenantId,
        messageId: data.messageId,
        attempt: job.attemptsMade + 1,
      },
      'Send failed; retrying',
    );
    throw error;
  }

  /** Keeps what was already sent on the job, for its next attempt. False when that failed. */
  private async remember(
    job: Job,
    data: MessageSendJob,
    sent: NonNullable<MessageSendJob['sent']>,
  ): Promise<boolean> {
    try {
      await job.updateData({ ...data, sent });
      return true;
    } catch (error) {
      this.logger.error(
        { jobId: job.id, messageId: data.messageId, err: (error as Error).message },
        'Could not keep the send on its job',
      );
      return false;
    }
  }

  /** A broken token or permission (M1-26): flag the channel once and tell the admins. */
  private async flagChannel(data: MessageSendJob, row: LoadedMessage, failure: Failure) {
    if (!failure.needsAttention) return;
    try {
      await this.health.flag(data.tenantId, row.channelId, sendFailureReason(Number(failure.code)));
    } catch (flagError) {
      this.logger.error(
        { tenantId: data.tenantId, channelId: row.channelId, err: (flagError as Error).message },
        'Could not flag the channel',
      );
    }
  }

  private async sendWhatsApp(
    data: MessageSendJob,
    row: LoadedMessage,
  ): Promise<{ externalId: string }> {
    const { accessToken } = openWhatsappCredentials(this.box, row.credentials);
    const sender = new WhatsAppSender(this.graph, { phoneNumberId: row.assetId, accessToken });
    const content = row.content;
    if (content.type === 'text') return sender.sendText(row.recipient!, content.text);
    if (isSendableMedia(content)) {
      const file = await this.file(data, row);
      return sender.sendMedia(row.recipient!, {
        kind: content.type,
        ...file,
        caption: 'caption' in content ? (content.caption ?? undefined) : undefined,
      });
    }
    if (content.type === 'template') {
      const template = await this.template(data.tenantId, row.channelId, content);
      return sender.sendTemplate(row.recipient!, {
        name: content.name,
        language: content.language,
        parameters: templatePlaceholders(template).map((p, i) => ({
          ...p,
          value: content.variables[i] ?? '',
        })),
      });
    }
    throw new FinalFailure('unsupported', 'This kind of message cannot be sent yet.');
  }

  /** Messenger and Instagram (M1-25): through the Page, with the Page token. */
  private messagingSender(row: LoadedMessage): MetaMessagingSender {
    return new MetaMessagingSender(this.graph, {
      channel: row.channelType === 'instagram' ? 'instagram' : 'messenger',
      pageId: (row.meta as MessengerChannelMeta).pageId,
      accessToken: openPageCredentials(this.box, row.credentials).pageAccessToken,
    });
  }

  private async sendMessaging(
    data: MessageSendJob,
    row: LoadedMessage,
  ): Promise<{ externalId: string }> {
    const sender = this.messagingSender(row);
    const content = row.content;
    if (content.type === 'text') return sender.sendText(row.recipient!, content.text);
    if (isSendableMedia(content)) {
      const file = await this.file(data, row);
      return sender.sendMedia(row.recipient!, { kind: content.type, ...file });
    }
    throw new FinalFailure('unsupported', 'This kind of message cannot be sent on this channel.');
  }

  /** The attached file's bytes from object storage. */
  private async file(data: MessageSendJob, row: LoadedMessage) {
    if (!row.storageKey || !row.mime) {
      throw new FinalFailure('file_missing', 'The attached file is no longer available.');
    }
    const bytes = await this.storage.get(data.tenantId, row.storageKey);
    return { bytes, mime: row.mime, filename: row.filename ?? undefined };
  }

  /** What went wrong, in Meta's error table's words, and whether to try again (§10.5). */
  private classify(error: unknown, job: Job, channelType: LoadedMessage['channelType']): Failure {
    if (error instanceof FinalFailure) {
      return { code: error.code, text: error.text, needsAttention: false, retry: false };
    }
    const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
    const sendError: ChannelSendError =
      channelType === 'whatsapp'
        ? toChannelSendError(error)
        : toChannelSendError(error, messagingErrorMapping(channelType));
    const mapped = sendError.error;
    this.metrics.metaSendErrors.inc({ channel_type: channelType, code: String(mapped.code) });
    const retry =
      mapped.retry === 'backoff' || mapped.retry === 'later'
        ? !lastAttempt
        : mapped.retry === 'once'
          ? job.attemptsMade === 0 && !lastAttempt
          : false;
    return {
      code: String(mapped.code),
      text: mapped.message,
      needsAttention: mapped.channelState === 'needs_attention',
      retry,
    };
  }

  /** The template as synced, for its variable names; it may have been deleted since. */
  private async template(
    tenantId: string,
    channelId: string,
    content: { name: string; language: string },
  ) {
    const [found] = await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .select({ components: waTemplates.components, status: waTemplates.status })
        .from(waTemplates)
        .where(
          and(
            eq(waTemplates.channelId, channelId),
            eq(waTemplates.name, content.name),
            eq(waTemplates.language, content.language),
          ),
        )
        .limit(1),
    );
    if (!found || found.status !== 'APPROVED') {
      throw new FinalFailure(
        'template_unavailable',
        'This template is no longer approved. Choose another template and send again.',
      );
    }
    return found;
  }

  private async load(data: MessageSendJob, createdAt: Date) {
    return this.db.withTenant(data.tenantId, null, async (tx) => {
      const [found] = await tx
        .select({
          status: messages.status,
          content: messages.content,
          conversationId: messages.conversationId,
          channelId: messages.channelId,
          channelStatus: channels.status,
          channelType: channels.type,
          assetId: channels.externalId,
          meta: channels.externalMeta,
          credentials: channels.credentialsEnc,
          contactId: conversations.contactId,
          storageKey: attachments.storageKey,
          mime: attachments.mime,
          filename: attachments.filename,
        })
        .from(messages)
        .innerJoin(channels, eq(channels.id, messages.channelId))
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .leftJoin(
          attachments,
          and(
            eq(attachments.messageId, messages.id),
            eq(attachments.messageCreatedAt, messages.createdAt),
          ),
        )
        .where(and(eq(messages.id, data.messageId), eq(messages.createdAt, createdAt)))
        .limit(1);
      if (!found) return undefined;
      // The customer's id on this channel (wa_id, PSID or IGSID).
      const [identity] = await tx
        .select({ externalId: contactIdentities.externalId })
        .from(contactIdentities)
        .where(
          and(
            eq(contactIdentities.contactId, found.contactId),
            eq(contactIdentities.channelId, found.channelId),
          ),
        )
        .limit(1);
      return { ...found, recipient: identity?.externalId ?? null };
    });
  }

  private markSent(
    data: MessageSendJob,
    createdAt: Date,
    channelId: string,
    externalId: string,
    captionError: string | null,
  ) {
    return this.db.withTenant(data.tenantId, null, async (tx) => {
      // Status webhooks find the message through this row (they may arrive before it: M1-18).
      await tx
        .insert(messageExternalIds)
        .values({
          tenantId: data.tenantId,
          channelId,
          externalId,
          messageId: data.messageId,
          messageCreatedAt: createdAt,
        })
        .onConflictDoNothing();
      await tx
        .update(messages)
        .set({
          status: 'sent',
          externalId,
          ...(captionError ? { errorCode: CAPTION_NOT_SENT, errorText: captionError } : {}),
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(messages.id, data.messageId),
            eq(messages.createdAt, createdAt),
            eq(messages.status, 'queued'),
          ),
        );
    });
  }

  private markFailed(data: MessageSendJob, createdAt: Date, code: string, text: string) {
    return this.db.withTenant(data.tenantId, null, (tx) =>
      tx
        .update(messages)
        .set({ status: 'failed', errorCode: code, errorText: text, updatedAt: sql`now()` })
        .where(
          and(
            eq(messages.id, data.messageId),
            eq(messages.createdAt, createdAt),
            eq(messages.status, 'queued'),
          ),
        ),
    );
  }

  private publish(data: MessageSendJob, conversationId: string, status: 'sent' | 'failed') {
    return this.events.publish({
      type: 'message.status',
      tenantId: data.tenantId,
      conversationId,
      messageId: data.messageId,
      status,
    });
  }
}
