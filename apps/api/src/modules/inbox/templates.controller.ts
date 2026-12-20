import { Controller, Get } from '@nestjs/common';
import {
  AppError,
  channelHasTemplates,
  conversationParamsSchema,
  renderTemplate,
  templatePlaceholders,
  templateTextParts,
  templateUnsendableReason,
  type InboxTemplateListResponse,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { ConversationsRepository } from './conversations.repository';
import { TemplatesRepository } from './templates.repository';

/**
 * The template picker (M1-22; FR-TPL-04): approved templates of the conversation's WhatsApp
 * channel. Only members who may reply see it; a conversation they cannot see answers 404.
 */
@Controller('conversations')
export class TemplatesController {
  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly templates: TemplatesRepository,
  ) {}

  @Get(':id/templates')
  @RequirePermission('inbox.reply')
  async list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(conversationParamsSchema) params: { id: string },
  ): Promise<InboxTemplateListResponse> {
    const viewer = {
      tenantId: ws.tenantId,
      userId: user.id,
      membershipId: ws.membershipId,
      permissions: ws.permissions,
    };
    const conversation = await this.conversations.findOne(viewer, params.id);
    if (!conversation) throw new AppError('NOT_FOUND');
    if (!channelHasTemplates(conversation.channelType)) return { data: [] };
    const rows = await this.templates.approvedFor(viewer, params.id);
    return {
      data: rows.map((t) => ({
        id: t.id,
        name: t.name,
        language: t.language,
        category: t.category,
        status: t.status,
        text: renderTemplate(t, []),
        placeholders: templatePlaceholders(t),
        components: templateTextParts(t),
        unsendableReason: templateUnsendableReason(t),
      })),
    };
  }
}
