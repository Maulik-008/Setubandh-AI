import { Injectable } from '@nestjs/common';
import { permissionsFor } from '@setubandh/shared';
import { TenancyRepository } from './tenancy.repository';
import type { WorkspaceContext } from './tenant.guard';

/**
 * A member's context in a workspace, read from the database each time (no cache): the same check
 * TenantGuard makes for HTTP requests, for callers outside HTTP (the realtime gateway, M1-19).
 */
@Injectable()
export class MembershipService {
  constructor(private readonly repo: TenancyRepository) {}

  async context(userId: string, tenantId: string): Promise<WorkspaceContext | null> {
    const membership = await this.repo.findActiveMembership(userId, tenantId);
    if (!membership) return null;
    return {
      tenantId,
      membershipId: membership.id,
      role: membership.role,
      permissions: permissionsFor(membership.role, membership),
      availability: membership.availability,
    };
  }
}
