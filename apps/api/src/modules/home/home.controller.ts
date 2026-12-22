import { Controller, Get } from '@nestjs/common';
import type { HomeSummary } from '@setubandh/shared';
import { RequirePermission } from '../../core/access';
import { CurrentUser, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { HomeService } from './home.service';

/** `/v1/home` (M1-28): the Home screen's numbers, waiting list and setup checklist. */
@Controller('home')
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Get('summary')
  @RequirePermission()
  summary(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
  ): Promise<HomeSummary> {
    return this.home.summary({
      tenantId: ws.tenantId,
      userId: user.id,
      membershipId: ws.membershipId,
      permissions: ws.permissions,
    });
  }
}
