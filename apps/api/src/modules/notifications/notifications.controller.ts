import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  markNotificationsReadSchema,
  notificationListQuerySchema,
  updateNotificationPreferenceSchema,
  type MarkNotificationsRead,
  type NotificationList,
  type NotificationPreferencesResponse,
  type UpdateNotificationPreference,
} from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodQuery } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { NotificationsService } from './notifications.service';

const viewer = (ws: WorkspaceContext, user: AuthUser) => ({
  tenantId: ws.tenantId,
  userId: user.id,
  membershipId: ws.membershipId,
});

/** `/v1/notifications` (M1-29): the bell. Any member, their own notifications only. */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @RequirePermission()
  list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodQuery(notificationListQuerySchema) query: { cursor?: string },
  ): Promise<NotificationList> {
    return this.notifications.list(viewer(ws, user), query.cursor);
  }

  @Post('read')
  @HttpCode(200)
  @RequirePermission()
  read(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodBody(markNotificationsReadSchema) body: MarkNotificationsRead,
  ): Promise<{ unreadCount: number }> {
    return this.notifications.markRead(viewer(ws, user), body);
  }
}

/** `/v1/me/notification-preferences` (M1-29): this member's switches in this workspace. */
@Controller('me/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @RequirePermission()
  get(@CurrentWorkspace() ws: WorkspaceContext): Promise<NotificationPreferencesResponse> {
    return this.notifications.preferences(ws);
  }

  @Put()
  @RequirePermission()
  set(
    @CurrentWorkspace() ws: WorkspaceContext,
    @ZodBody(updateNotificationPreferenceSchema) body: UpdateNotificationPreference,
  ): Promise<NotificationPreferencesResponse> {
    return this.notifications.setPreference(ws, body);
  }
}
