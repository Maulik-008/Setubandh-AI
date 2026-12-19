import { Controller, Get } from '@nestjs/common';
import { attachmentParamsSchema, type AttachmentUrlResponse } from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { AttachmentsService } from './attachments.service';

/**
 * Media of inbox messages (M1-18). Any member may call it; the service checks that the member
 * may see the attachment's conversation (inbox.view_all, assigned to them, or unassigned with
 * inbox.view_unassigned).
 */
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get(':id')
  @RequirePermission()
  url(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(attachmentParamsSchema) params: { id: string },
  ): Promise<AttachmentUrlResponse> {
    return this.attachments.url(ws, user.id, params.id);
  }
}
