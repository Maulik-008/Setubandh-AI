import { Controller, Headers, HttpCode, Post, Res } from '@nestjs/common';
import {
  AppError,
  conversationParamsSchema,
  idempotencyKeySchema,
  messageParamsSchema,
  sendMessageRequestSchema,
  type SendMessageRequest,
  type ThreadMessage,
} from '@setubandh/shared';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import type { InboxViewer } from './conversations.repository';
import { MessagesService } from './messages.service';

const viewer = (ws: WorkspaceContext, user: AuthUser): InboxViewer => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
  permissions: ws.permissions,
});

/** A suspended workspace keeps signing in and receiving, but sends nothing (M1-30, plan §4.6). */
function assertCanSend(ws: WorkspaceContext): void {
  if (ws.tenantStatus === 'suspended') throw new AppError('WORKSPACE_SUSPENDED');
}

/** Replies (M1-21). Only members who may reply (`inbox.reply`), on conversations they can see. */
@Controller('conversations')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  /** 201 with the queued message; 200 with the first one when the key was used before. */
  @Post(':id/messages')
  @RequirePermission('inbox.reply')
  async send(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
    @Headers('idempotency-key') rawKey: string | undefined,
    @ZodBody(sendMessageRequestSchema) body: SendMessageRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ThreadMessage> {
    assertCanSend(ws);
    const key = idempotencyKeySchema.safeParse(rawKey);
    if (!key.success) {
      throw new AppError('VALIDATION_FAILED', {
        details: {
          fields: {
            'Idempotency-Key': rawKey ? key.error.issues[0]!.message : 'This header is required.',
          },
        },
      });
    }
    const result = await this.messages.send(viewer(ws, user), params.id, key.data, body, {
      assignOnReply: ws.assignOnReply,
    });
    reply.status(result.replayed ? 200 : 201);
    return result.message;
  }

  @Post(':id/messages/:messageId/retry')
  @HttpCode(200)
  @RequirePermission('inbox.reply')
  retry(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(messageParamsSchema) params: { id: string; messageId: string },
  ): Promise<ThreadMessage> {
    assertCanSend(ws);
    return this.messages.retry(viewer(ws, user), params.id, params.messageId);
  }
}
