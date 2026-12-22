import { Injectable } from '@nestjs/common';
import {
  parseNotificationOverrides,
  permissionsFor,
  type MembershipRole,
  type NotificationPreferenceOverrides,
  type Permission,
  type UpdateNotificationPreference,
} from '@setubandh/shared';
import { TenancyRepository } from './tenancy.repository';
import type { WorkspaceContext } from './tenant.guard';

/**
 * A member's context in a workspace, read from the database each time (no cache): the same check
 * TenantGuard makes for HTTP requests, for callers outside HTTP (the realtime gateway, M1-19).
 */
export interface ActiveMember {
  membershipId: string;
  name: string;
  role: MembershipRole;
  permissions: Permission[];
  notificationOverrides: NotificationPreferenceOverrides;
}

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
      assignOnReply: membership.assignOnReply,
      tenantStatus: membership.tenantStatus,
    };
  }

  /** Home's "invite a teammate" step (M1-28): another member, or any invitation sent. */
  teamStarted(tenantId: string): Promise<boolean> {
    return this.repo.teamStarted(tenantId);
  }

  /** Display names of members of this workspace, by membership id (the inbox list, M1-20). */
  async names(tenantId: string, membershipIds: string[]): Promise<Map<string, string>> {
    if (membershipIds.length === 0) return new Map();
    const rows = await this.repo.memberNames(tenantId, membershipIds);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Active members with their names and permissions; ids that are not active members are left out. */
  async activeMembers(tenantId: string, membershipIds: string[]): Promise<ActiveMember[]> {
    if (membershipIds.length === 0) return [];
    const rows = await this.repo.activeMembers(tenantId, membershipIds);
    return rows.map((r) => ({
      membershipId: r.id,
      name: r.name,
      role: r.role,
      permissions: [...permissionsFor(r.role, r)],
      notificationOverrides: parseNotificationOverrides(r.notificationPreferences),
    }));
  }

  /** Every active member's role, permissions and notification switches (M1-29). */
  async notificationAudience(tenantId: string): Promise<Omit<ActiveMember, 'name'>[]> {
    const rows = await this.repo.activeMembersOfTenant(tenantId);
    return rows.map((r) => ({
      membershipId: r.id,
      role: r.role,
      permissions: [...permissionsFor(r.role, r)],
      notificationOverrides: parseNotificationOverrides(r.notificationPreferences),
    }));
  }

  /** What this member changed from the notification defaults (M1-29). */
  async notificationOverrides(
    tenantId: string,
    membershipId: string,
  ): Promise<NotificationPreferenceOverrides> {
    return parseNotificationOverrides(
      await this.repo.notificationPreferences(tenantId, membershipId),
    );
  }

  async setNotificationPreference(
    tenantId: string,
    membershipId: string,
    change: UpdateNotificationPreference,
  ): Promise<NotificationPreferenceOverrides> {
    return parseNotificationOverrides(
      await this.repo.setNotificationPreference(
        tenantId,
        membershipId,
        change.event,
        change.channel,
        change.enabled,
      ),
    );
  }
}
