import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppError,
  mediaKindFor,
  type NormalisedContent,
  type SendMessageRequest,
  type ThreadMessage,
} from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { FilesService } from '../files';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';
import { ConversationsService } from './conversations.service';
import { MessagesRepository, type OutboundFile } from './messages.repository';
import { OUTBOUND_QUEUE_TOKEN, type OutboundQueue } from './outbound.queue';

/**
 * Replies from the team (M1-21; FR-INBOX-12, 13). The API stores the message as `queued` and
 * queues it; the worker sends it and moves its status. Logs carry ids only (rule 7).
 */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    private readonly repo: MessagesRepository,
    private readonly conversationsRepo: ConversationsRepository,
    private readonly conversations: ConversationsService,
    private readonly files: FilesService,
    private readonly events: AppEventsPublisher,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly queue: OutboundQueue,
  ) {}

  async send(
    viewer: InboxViewer,
    conversationId: string,
    key: string,
    input: SendMessageRequest,
  ): Promise<{ message: ThreadMessage; replayed: boolean }> {
    if (!(await this.conversationsRepo.findOne(viewer, conversationId))) {
      throw new AppError('NOT_FOUND');
    }
    const channel = await this.repo.channelOf(viewer, conversationId);
    if (!channel) throw new AppError('NOT_FOUND');
    if (channel.channelStatus === 'disconnected') throw new AppError('CHANNEL_DISCONNECTED');

    let file: OutboundFile | undefined;
    let content: NormalisedContent;
    if (input.fileId) {
      const ready = await this.files.readyFile(viewer.tenantId, viewer.userId, input.fileId);
      const kind = mediaKindFor(ready.mime);
      if (kind === 'audio' && input.text) {
        throw new AppError('VALIDATION_FAILED', {
          details: {
            fields: { text: 'Audio is sent without a caption. Send the text on its own.' },
          },
        });
      }
      file = { ...ready, kind };
      // The channel's media id is not known yet; the worker uploads the stored copy.
      const media = { id: input.fileId, mime: ready.mime, sha256: null };
      const caption = input.text ?? null;
      content =
        kind === 'audio'
          ? { type: 'audio', media, voice: false }
          : kind === 'document'
            ? { type: 'document', media, caption, filename: ready.filename }
            : { type: kind, media, caption };
    } else {
      content = { type: 'text', text: input.text! };
    }

    const stored = await this.repo.storeOutbound(viewer, {
      conversationId,
      channelId: channel.channelId,
      key,
      content,
      file,
    });
    if (!stored.replayed) await this.dispatch(viewer, conversationId, stored);
    return {
      message: await this.conversations.message(viewer, conversationId, stored.messageId),
      replayed: stored.replayed,
    };
  }

  /** Sends a failed message again (FR-INBOX-12). */
  async retry(
    viewer: InboxViewer,
    conversationId: string,
    messageId: string,
  ): Promise<ThreadMessage> {
    if (!(await this.conversationsRepo.findOne(viewer, conversationId))) {
      throw new AppError('NOT_FOUND');
    }
    const channel = await this.repo.channelOf(viewer, conversationId);
    if (channel?.channelStatus === 'disconnected') throw new AppError('CHANNEL_DISCONNECTED');
    const requeued = await this.repo.requeue(viewer, conversationId, messageId);
    if (!requeued) {
      // Missing, or not a failed outbound message: tell which.
      await this.conversations.message(viewer, conversationId, messageId);
      throw new AppError('CONFLICT', { message: 'Only a message that failed can be sent again.' });
    }
    await this.dispatch(viewer, conversationId, {
      messageId,
      createdAt: requeued.createdAt,
      replayed: false,
    });
    return this.conversations.message(viewer, conversationId, messageId);
  }

  private async dispatch(
    viewer: InboxViewer,
    conversationId: string,
    stored: { messageId: string; createdAt: Date; replayed: boolean },
  ) {
    await this.queue.enqueue({
      tenantId: viewer.tenantId,
      messageId: stored.messageId,
      messageCreatedAt: stored.createdAt.toISOString(),
    });
    this.logger.log({ tenantId: viewer.tenantId, messageId: stored.messageId }, 'Message queued');
    await this.events.publish({
      type: 'message.created',
      tenantId: viewer.tenantId,
      conversationId,
      messageId: stored.messageId,
    });
  }
}
