import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  adminCreateInviteCodeRequestSchema,
  adminIdParamsSchema,
  adminInviteCodeListQuerySchema,
  adminRevokeInviteCodeRequestSchema,
  adminSetSignupModeRequestSchema,
  type AdminCreateInviteCodeRequest,
  type AdminCreatedInviteCode,
  type AdminInviteCode,
  type AdminInviteCodeList,
  type AdminSetSignupModeRequest,
  type AdminSignupSettings,
} from '@setubandh/shared';
import { AdminPermission } from '../../core/access';
import { ZodBody, ZodParams, ZodQuery } from '../../core/validation';
import { AdminSignupService } from './admin-signup.service';
import { CurrentAdmin, type CurrentAdminContext } from './admin.guard';

/** Signup mode (M1-31, plan §4.1): `open` or `invite_code`. */
@Controller('admin/signup')
export class AdminSignupController {
  constructor(private readonly signup: AdminSignupService) {}

  @AdminPermission('signup.manage')
  @Get()
  get(): Promise<AdminSignupSettings> {
    return this.signup.settings();
  }

  @AdminPermission('signup.manage')
  @Put()
  set(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodBody(adminSetSignupModeRequestSchema) body: AdminSetSignupModeRequest,
  ): Promise<AdminSignupSettings> {
    return this.signup.setMode(admin, body);
  }
}

/** Invite codes for the private pilot (M1-31). The plain code is in the create response only. */
@Controller('admin/invite-codes')
export class AdminInviteCodesController {
  constructor(private readonly signup: AdminSignupService) {}

  @AdminPermission('signup.manage')
  @Get()
  list(
    @ZodQuery(adminInviteCodeListQuerySchema) query: { cursor?: string },
  ): Promise<AdminInviteCodeList> {
    return this.signup.invites(query.cursor);
  }

  @AdminPermission('signup.manage')
  @Post()
  @HttpCode(201)
  create(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodBody(adminCreateInviteCodeRequestSchema) body: AdminCreateInviteCodeRequest,
  ): Promise<AdminCreatedInviteCode> {
    return this.signup.createInvite(admin, body);
  }

  @AdminPermission('signup.manage')
  @Post(':id/revoke')
  @HttpCode(200)
  revoke(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodParams(adminIdParamsSchema) params: { id: string },
    @ZodBody(adminRevokeInviteCodeRequestSchema) body: { reason: string },
  ): Promise<AdminInviteCode> {
    return this.signup.revokeInvite(admin, params.id, body.reason);
  }
}
