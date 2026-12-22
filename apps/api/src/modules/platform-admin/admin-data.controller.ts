import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  adminAuditQuerySchema,
  adminIdParamsSchema,
  adminNoteRequestSchema,
  adminReplayRequestSchema,
  adminSetLimitsRequestSchema,
  adminSuspendRequestSchema,
  adminTenantListQuerySchema,
  adminWebhookListQuerySchema,
  type AdminAuditList,
  type AdminAuditQuery,
  type AdminChannelHealth,
  type AdminNoteRequest,
  type AdminReplayRequest,
  type AdminReplayResponse,
  type AdminSetLimitsRequest,
  type AdminSuspendRequest,
  type AdminTenantDetail,
  type AdminTenantList,
  type AdminTenantListQuery,
  type AdminWebhookDetail,
  type AdminWebhookList,
  type AdminWebhookListQuery,
} from '@setubandh/shared';
import { AdminPermission } from '../../core/access';
import { ZodBody, ZodParams, ZodQuery } from '../../core/validation';
import { AdminDataService } from './admin-data.service';
import { CurrentAdmin, type CurrentAdminContext } from './admin.guard';

type IdParams = { id: string };

/** Tenants (M1-30, P9-03): list, detail, suspend and unsuspend, internal note. */
@Controller('admin/tenants')
export class AdminTenantsController {
  constructor(private readonly data: AdminDataService) {}

  @AdminPermission('tenants.view')
  @Get()
  list(
    @ZodQuery(adminTenantListQuerySchema) query: AdminTenantListQuery,
  ): Promise<AdminTenantList> {
    return this.data.tenants(query);
  }

  @AdminPermission('tenants.view')
  @Get(':id')
  detail(@ZodParams(adminIdParamsSchema) params: IdParams): Promise<AdminTenantDetail> {
    return this.data.tenant(params.id);
  }

  @AdminPermission('tenants.suspend')
  @Post(':id/suspend')
  @HttpCode(200)
  suspend(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodParams(adminIdParamsSchema) params: IdParams,
    @ZodBody(adminSuspendRequestSchema) body: AdminSuspendRequest,
  ): Promise<AdminTenantDetail> {
    return this.data.setSuspended(admin, params.id, true, body.reason);
  }

  @AdminPermission('tenants.suspend')
  @Post(':id/unsuspend')
  @HttpCode(200)
  unsuspend(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodParams(adminIdParamsSchema) params: IdParams,
    @ZodBody(adminSuspendRequestSchema) body: AdminSuspendRequest,
  ): Promise<AdminTenantDetail> {
    return this.data.setSuspended(admin, params.id, false, body.reason);
  }

  @AdminPermission('tenants.limits')
  @Post(':id/limits')
  @HttpCode(200)
  limits(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodParams(adminIdParamsSchema) params: IdParams,
    @ZodBody(adminSetLimitsRequestSchema) body: AdminSetLimitsRequest,
  ): Promise<AdminTenantDetail> {
    return this.data.setLimits(admin, params.id, body);
  }

  @AdminPermission('tenants.note')
  @Put(':id/note')
  note(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodParams(adminIdParamsSchema) params: IdParams,
    @ZodBody(adminNoteRequestSchema) body: AdminNoteRequest,
  ): Promise<AdminTenantDetail> {
    return this.data.setNote(admin, params.id, body);
  }
}

/** Raw Meta webhook events and replay (M1-30, P9-06). */
@Controller('admin/webhook-events')
export class AdminWebhooksController {
  constructor(private readonly data: AdminDataService) {}

  @AdminPermission('webhooks.view')
  @Get()
  list(
    @ZodQuery(adminWebhookListQuerySchema) query: AdminWebhookListQuery,
  ): Promise<AdminWebhookList> {
    return this.data.webhooks(query);
  }

  @AdminPermission('webhooks.replay')
  @Post('replay')
  @HttpCode(202)
  replay(
    @CurrentAdmin() admin: CurrentAdminContext,
    @ZodBody(adminReplayRequestSchema) body: AdminReplayRequest,
  ): Promise<AdminReplayResponse> {
    return this.data.replay(admin, body);
  }

  @AdminPermission('webhooks.view')
  @Get(':id')
  detail(@ZodParams(adminIdParamsSchema) params: IdParams): Promise<AdminWebhookDetail> {
    return this.data.webhook(params.id);
  }
}

/** Channels that need attention across tenants (M1-30, FR-ADM-09 subset). */
@Controller('admin/channels')
export class AdminChannelsController {
  constructor(private readonly data: AdminDataService) {}

  @AdminPermission('channels.view')
  @Get('health')
  health(): Promise<AdminChannelHealth> {
    return this.data.channelHealth();
  }
}

/** The platform audit log (M1-30, FR-ADM-18 subset). */
@Controller('admin/audit-logs')
export class AdminAuditController {
  constructor(private readonly data: AdminDataService) {}

  @AdminPermission('audit.view')
  @Get()
  list(@ZodQuery(adminAuditQuerySchema) query: AdminAuditQuery): Promise<AdminAuditList> {
    return this.data.auditLog(query);
  }
}
