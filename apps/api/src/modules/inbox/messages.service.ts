import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppError,
  canSendFreeform,
  channelHasTemplates,
  mediaKindFor,
  renderTemplate,
  templatePlaceholders,
  templateUnsendableReason,
  type ChannelType,
  type NormalisedContent,
  type SendMessageRequest,
  type ThreadMessage,
} from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { FilesService } from '../files';
import { MembershipService } from '../tenancy';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';
import { ConversationsService } from './conversations.service';
import { MessagesRepository, type OutboundFile } from './messages.repository';
import { OUTBOUND_QUEUE_TOKEN, type OutboundQueue } from './outbound.queue';
import { TemplatesRepository } from './templates.repository';

/** Messenger and Instagram have no template to restart a chat in MVP 1 (plan §4.4). */
const NO_TEMPLATE_WINDOW_MESSAGE =
  'The customer has to write first. Replies are allowed for 24 hours after their last message.';

function windowClosed(channelType: ChannelType): AppError {
  return new AppError(
    'CONVERSATION_WINDOW_CLOSED',
    channelHasTemplates(channelType) ? {} : { message: NO_TEMPLATE_WINDOW_MESSAGE },
  );
}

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
    private readonly templates: TemplatesRepository,
    private readonly memberships: MembershipService,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly queue: OutboundQueue,
  ) {}

  async send(
    viewer: InboxViewer,
    conversationId: string,
    key: string,
    input: SendMessageRequest,
    options: { assignOnReply: boolean } = { assignOnReply: false },
  ): Promise<{ message: ThreadMessage; replayed: boolean }> {
    const conversation = await this.conversationsRepo.findOne(viewer, conversationId);
    if (!conversation) throw new AppError('NOT_FOUND');
    const channel = await this.repo.channelOf(viewer, conversationId);
    if (!channel) throw new AppError('NOT_FOUND');
    if (channel.channelStatus === 'disconnected') throw new AppError('CHANNEL_DISCONNECTED');

    let file: OutboundFile | undefined;
    let content: NormalisedContent;
    if (input.template) {
      content = await this.templateContent(
        viewer,
        channel.channelId,
        conversation.channelType,
        input.template,
      );
    } else if (!canSendFreeform(conversation)) {
      // The rule the UI follows too (M1-22): no free text or files outside the window.
      throw windowClosed(conversation.channelType);
    } else if (input.fileId) {
      const ready = await this.files.readyFile(viewer.tenantId, viewer.userId, input.fileId);
      const kind = mediaKindFor(ready.mime);
      if (kind === 'document' && conversation.channelType === 'instagram') {
        // Instagram DMs take images, videos and audio only (M1-25).
        throw new AppError('VALIDATION_FAILED', {
          details: {
            fields: {
              fileId: 'Instagram does not accept files. Send an image, a video or an audio file.',
            },
          },
        });
      }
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

    const assignToSender =
      options.assignOnReply &&
      conversation.assigneeMembershipId === null &&
      viewer.permissions.includes('inbox.assign_self')
        ? {
            name:
              (await this.memberships.names(viewer.tenantId, [viewer.membershipId])).get(
                viewer.membershipId,
              ) ?? 'Former member',
          }
        : undefined;
    const stored = await this.repo.storeOutbound(viewer, {
      conversationId,
      channelId: channel.channelId,
      key,
      content,
      file,
      assignToSender,
    });
    if (!stored.replayed) await this.dispatch(viewer, conversationId, stored);
    else if (stored.isQueued) await this.enqueue(viewer, conversationId, stored);
    if (stored.assigned) {
      // It left the Unassigned view: tell that audience too (M1-23).
      await this.events.publish({
        type: 'conversation.changed',
        tenantId: viewer.tenantId,
        conversationId,
        previousAssigneeMembershipId: null,
      });
    }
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
    const conversation = await this.conversationsRepo.findOne(viewer, conversationId);
    if (!conversation) throw new AppError('NOT_FOUND');
    const channel = await this.repo.channelOf(viewer, conversationId);
    if (channel?.channelStatus === 'disconnected') throw new AppError('CHANNEL_DISCONNECTED');
    const failed = await this.repo.failedContent(viewer, conversationId, messageId);
    if (failed && failed.type !== 'template' && !canSendFreeform(conversation)) {
      throw windowClosed(conversation.channelType);
    }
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

  /** The thread copy of an approved template with its variables filled in (FR-TPL-04). */
  private async templateContent(
    viewer: InboxViewer,
    channelId: string,
    channelType: ChannelType,
    request: { id: string; variables: string[] },
  ): Promise<NormalisedContent> {
    const invalid = (message: string) =>
      new AppError('VALIDATION_FAILED', { details: { fields: { template: message } } });
    if (!channelHasTemplates(channelType)) {
      throw invalid('Templates can only be sent on WhatsApp.');
    }
    const template = await this.templates.find(viewer, request.id);
    if (!template || template.channelId !== channelId) {
      throw invalid('Choose a template of this conversation’s WhatsApp number.');
    }
    if (template.status !== 'APPROVED') {
      throw invalid('This template is not approved by Meta, so it cannot be sent.');
    }
    const unsendable = templateUnsendableReason(template);
    if (unsendable) throw invalid(unsendable);
    const expected = templatePlaceholders(template).length;
    if (request.variables.length !== expected) {
      throw invalid(
        expected === 1 ? 'This template needs 1 value.' : `This template needs ${expected} values.`,
      );
    }
    return {
      type: 'template',
      name: template.name,
      language: template.language,
      text: renderTemplate(template, request.variables),
      variables: request.variables,
    };
  }

  private async dispatch(
    viewer: InboxViewer,
    conversationId: string,
    stored: { messageId: string; createdAt: Date; replayed: boolean },
  ) {
    await this.enqueue(viewer, conversationId, stored);
    await this.events.publish({
      type: 'message.created',
      tenantId: viewer.tenantId,
      conversationId,
      messageId: stored.messageId,
    });
  }

  /**
   * The message is stored already. When it cannot be queued (Valkey is away) it becomes a failed
   * message, so the agent sees it and gets Retry, instead of one that says "sending" for ever.
   * Queueing twice is harmless: the job id is the message id.
   */
  private async enqueue(
    viewer: InboxViewer,
    conversationId: string,
    stored: { messageId: string; createdAt: Date },
  ): Promise<void> {
    const ids = { tenantId: viewer.tenantId, messageId: stored.messageId };
    try {
      await this.queue.enqueue({ ...ids, messageCreatedAt: stored.createdAt.toISOString() });
      this.logger.log(ids, 'Message queued');
    } catch (error) {
      this.logger.error({ ...ids, err: (error as Error).message }, 'Could not queue a message');
      await this.repo.markNotQueued(viewer, conversationId, stored.messageId);
    }
  }
}
