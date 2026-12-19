import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  conversationCountsQuerySchema,
  conversationListQuerySchema,
  conversationParamsSchema,
  messageListQuerySchema,
  type ConversationCountsQuery,
  type ConversationCountsResponse,
  type ConversationListItem,
  type ConversationListQuery,
  type ConversationListResponse,
  type MessageListQuery,
  type MessageListResponse,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodParams, ZodQuery } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import type { InboxViewer } from './conversations.repository';
import { ConversationsService } from './conversations.service';

const viewer = (ws: WorkspaceContext, user: AuthUser): InboxViewer => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
  permissions: ws.permissions,
});

/**
 * The inbox list (M1-20). Any member may call it: rows are limited to conversations the member
 * may see (inbox.view_all, assigned to them, or unassigned with inbox.view_unassigned).
 */
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  @RequirePermission()
  list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodQuery(conversationListQuerySchema) query: ConversationListQuery,
  ): Promise<ConversationListResponse> {
    return this.conversations.list(viewer(ws, user), query);
  }

  @Get('counts')
  @RequirePermission()
  counts(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodQuery(conversationCountsQuerySchema) query: ConversationCountsQuery,
  ): Promise<ConversationCountsResponse> {
    return this.conversations.counts(viewer(ws, user), query.channelId);
  }

  @Get(':id')
  @RequirePermission()
  get(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
  ): Promise<ConversationListItem> {
    return this.conversations.get(viewer(ws, user), params.id);
  }

  /** The thread (M1-21). A conversation the member cannot see answers 404. */
  @Get(':id/messages')
  @RequirePermission()
  messages(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
    @ZodQuery(messageListQuerySchema) query: MessageListQuery,
  ): Promise<MessageListResponse> {
    return this.conversations.messages(viewer(ws, user), params.id, query);
  }

  @Post(':id/read')
  @HttpCode(204)
  @RequirePermission()
  async read(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
  ): Promise<void> {
    await this.conversations.markRead(viewer(ws, user), params.id);
  }
}
