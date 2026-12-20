import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditModule } from '../audit';
import { AdminAuthController, AdminMeController } from './admin-auth.controller';
import { AdminAuthRepository } from './admin-auth.repository';
import { AdminAuthService } from './admin-auth.service';
import { AdminLoginLockout } from './admin-lockout';
import { AdminTokenService } from './admin-tokens';
import { AdminGuard } from './admin.guard';

/**
 * Admin lite (M1-30, plan §4.6): the platform admin realm. A platform-scope module: it reads
 * platform tables directly and tenant tables only through `withTenant`.
 */
@Module({
  imports: [AuditModule],
  controllers: [AdminAuthController, AdminMeController],
  providers: [
    AdminAuthRepository,
    AdminAuthService,
    AdminLoginLockout,
    AdminTokenService,
    { provide: APP_GUARD, useClass: AdminGuard },
  ],
})
export class PlatformAdminModule {}
