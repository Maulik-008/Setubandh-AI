import { Controller, Get, HttpCode, Patch } from '@nestjs/common';
import {
  contactParamsSchema,
  updateContactRequestSchema,
  type ContactResponse,
  type UpdateContactRequest,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodParams } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import type { InboxViewer } from '../inbox';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { ContactsService } from './contacts.service';

const viewer = (ws: WorkspaceContext, user: AuthUser): InboxViewer => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
  permissions: ws.permissions,
});

/** `/v1/contacts` (M1-27): the contact panel. Reading needs a visible conversation of the contact. */
@Controller('contacts')
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get(':id')
  @RequirePermission()
  get(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(contactParamsSchema) params: { id: string },
  ): Promise<ContactResponse> {
    return this.contacts.get(viewer(ws, user), params.id);
  }

  @Patch(':id')
  @HttpCode(200)
  @RequirePermission('contacts.edit')
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(contactParamsSchema) params: { id: string },
    @ZodBody(updateContactRequestSchema) body: UpdateContactRequest,
  ): Promise<ContactResponse> {
    return this.contacts.update(viewer(ws, user), params.id, body);
  }
}
