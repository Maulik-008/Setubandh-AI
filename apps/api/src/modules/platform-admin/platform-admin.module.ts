import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ENV, type AppEnv } from '../../core/env';
import { AuditModule } from '../audit';
import { BillingModule } from '../billing';
import { AdminInviteCodesController, AdminSignupController } from './admin-signup.controller';
import { AdminSignupRepository } from './admin-signup.repository';
import { AdminSignupService } from './admin-signup.service';
import { AdminAuthController, AdminMeController } from './admin-auth.controller';
import { AdminAuthRepository } from './admin-auth.repository';
import { AdminAuthService } from './admin-auth.service';
import {
  AdminAuditController,
  AdminChannelsController,
  AdminTenantsController,
  AdminWebhooksController,
} from './admin-data.controller';
import { AdminDataRepository } from './admin-data.repository';
import { AdminDataService } from './admin-data.service';
import { AdminLoginLockout } from './admin-lockout';
import { AdminTokenService } from './admin-tokens';
import { AdminGuard } from './admin.guard';
import { ADMIN_REPLAY_QUEUE, BullAdminReplayQueue } from './replay.queue';
import './admin.openapi';

/**
 * Admin lite (M1-30, plan §4.6): the platform admin realm. A platform-scope module: it reads
 * platform tables directly and tenant tables only through `withTenant`.
 */
@Module({
  imports: [AuditModule, BillingModule],
  controllers: [
    AdminAuthController,
    AdminMeController,
    AdminTenantsController,
    AdminWebhooksController,
    AdminChannelsController,
    AdminAuditController,
    AdminSignupController,
    AdminInviteCodesController,
  ],
  providers: [
    AdminAuthRepository,
    AdminAuthService,
    AdminLoginLockout,
    AdminTokenService,
    AdminDataRepository,
    AdminDataService,
    AdminSignupRepository,
    AdminSignupService,
    {
      provide: ADMIN_REPLAY_QUEUE,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullAdminReplayQueue(env.REDIS_URL),
    },
    { provide: APP_GUARD, useClass: AdminGuard },
  ],
})
export class PlatformAdminModule {}
