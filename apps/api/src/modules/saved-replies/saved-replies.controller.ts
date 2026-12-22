import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  createSavedReplyRequestSchema,
  savedReplyParamsSchema,
  updateSavedReplyRequestSchema,
  type CreateSavedReplyRequest,
  type SavedReply,
  type SavedReplyListResponse,
  type UpdateSavedReplyRequest,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { SavedRepliesService, type SavedReplyActor } from './saved-replies.service';

const actor = (ws: WorkspaceContext, user: AuthUser): SavedReplyActor => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
  permissions: ws.permissions,
});

/**
 * `/v1/canned-responses` (requirements §12). Writing needs at least `saved_replies.manage_own`;
 * the service also needs `saved_replies.manage_shared` for a shared reply.
 */
@Controller('canned-responses')
export class SavedRepliesController {
  constructor(private readonly replies: SavedRepliesService) {}

  @Get()
  @RequirePermission()
  async list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
  ): Promise<SavedReplyListResponse> {
    return { data: await this.replies.list(actor(ws, user)) };
  }

  @Post()
  @RequirePermission('saved_replies.manage_own')
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodBody(createSavedReplyRequestSchema) body: CreateSavedReplyRequest,
  ): Promise<SavedReply> {
    return this.replies.create(actor(ws, user), body);
  }

  @Patch(':id')
  @HttpCode(200)
  @RequirePermission('saved_replies.manage_own')
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(savedReplyParamsSchema) params: { id: string },
    @ZodBody(updateSavedReplyRequestSchema) body: UpdateSavedReplyRequest,
  ): Promise<SavedReply> {
    return this.replies.update(actor(ws, user), params.id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('saved_replies.manage_own')
  async remove(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(savedReplyParamsSchema) params: { id: string },
  ): Promise<void> {
    await this.replies.remove(actor(ws, user), params.id);
  }
}
