import { UserScoped } from '../../core/access';
import { Controller, Delete, Get, Headers, HttpCode, Patch, Post } from '@nestjs/common';
import {
  deletePushSubscriptionSchema,
  pushSubscriptionSchema,
  updateMeRequestSchema,
  type MeResponse,
  type PushSubscriptionInput,
  type UpdateMeRequest,
} from '@setubandh/shared';
import { ZodBody } from '../../core/validation';
import { CurrentUser, type AuthUser } from '../auth';
import { UsersService } from './users.service';

/** The signed-in user's own profile. User-scoped (no workspace), so no X-Workspace-Id. */
@UserScoped()
@Controller('me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  me(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    return this.users.getMe(user.id);
  }

  @Patch()
  update(
    @CurrentUser() user: AuthUser,
    @ZodBody(updateMeRequestSchema) body: UpdateMeRequest,
  ): Promise<MeResponse> {
    return this.users.updateMe(user.id, body);
  }

  /** This browser's push subscription (M1-29). One per device, for every workspace. */
  @Post('push-subscriptions')
  @HttpCode(204)
  async subscribe(
    @CurrentUser() user: AuthUser,
    @ZodBody(pushSubscriptionSchema) body: PushSubscriptionInput,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<void> {
    await this.users.savePushSubscription(user.id, body, userAgent);
  }

  @Delete('push-subscriptions')
  @HttpCode(204)
  async unsubscribe(
    @CurrentUser() user: AuthUser,
    @ZodBody(deletePushSubscriptionSchema) body: { endpoint: string },
  ): Promise<void> {
    await this.users.deletePushSubscription(user.id, body.endpoint);
  }
}
