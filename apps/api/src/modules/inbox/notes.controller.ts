import { Controller, Get, Post } from '@nestjs/common';
import {
  conversationParamsSchema,
  createNoteRequestSchema,
  type CreateNoteRequest,
  type Note,
  type NoteListResponse,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import type { InboxViewer } from './conversations.repository';
import { NotesService } from './notes.service';

const viewer = (ws: WorkspaceContext, user: AuthUser): InboxViewer => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
  permissions: ws.permissions,
});

/** Private notes (M1-21). Reading needs only sight of the conversation; writing needs `inbox.reply`. */
@Controller('conversations')
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  @Get(':id/notes')
  @RequirePermission()
  async list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
  ): Promise<NoteListResponse> {
    return { data: await this.notes.list(viewer(ws, user), params.id) };
  }

  @Post(':id/notes')
  @RequirePermission('inbox.reply')
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
    @ZodBody(createNoteRequestSchema) body: CreateNoteRequest,
  ): Promise<Note> {
    return this.notes.create(viewer(ws, user), params.id, body);
  }
}
