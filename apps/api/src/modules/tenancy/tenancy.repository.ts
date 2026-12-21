import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  invitations,
  isNull,
  memberships,
  channels,
  ne,
  sql,
  tenants,
  users,
  type Database,
  type InvitationRole,
  type PlatformDb,
} from '@setubandh/db';
import {
  AppError,
  LEGAL_VERSION,
  WORKSPACE_FULL_MESSAGE,
  membersLimitMessage,
  type AvailabilityStatus,
  type LimitUsage,
  type MembershipRole,
} from '@setubandh/shared';
import { DATABASE } from '../../core/database';

type TenantInsert = typeof tenants.$inferInsert;

/**
 * Workspaces, memberships and invitations: platform scope (requirements §11.2), so no RLS here.
 * Every query names the tenant explicitly; workspace data tables use `db.withTenant()`.
 */
@Injectable()
export class TenancyRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The caller's active membership plus the settings that shape permissions. One indexed lookup. */
  async findActiveMembership(userId: string, tenantId: string) {
    const [row] = await this.db.platform
      .select({
        id: memberships.id,
        role: memberships.role,
        availability: memberships.availability,
        agentsSeeAllConversations: tenants.agentsSeeAllConversations,
        assignOnReply: tenants.assignOnReply,
        tenantStatus: tenants.status,
      })
      .from(memberships)
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.tenantId, tenantId),
          eq(memberships.status, 'active'),
        ),
      )
      .limit(1);
    return row;
  }

  listWorkspacesForUser(userId: string) {
    return this.db.platform
      .select({ id: tenants.id, name: tenants.name, role: memberships.role })
      .from(memberships)
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
      .orderBy(asc(tenants.name));
  }

  findUser(userId: string) {
    return this.db.platform.query.users.findFirst({ where: eq(users.id, userId) });
  }

  findUserByEmail(email: string) {
    return this.db.platform.query.users.findFirst({ where: eq(users.email, email) });
  }

  async setLastTenant(userId: string, tenantId: string): Promise<void> {
    await this.db.platform
      .update(users)
      .set({ lastTenantId: tenantId })
      .where(eq(users.id, userId));
  }

  /** New workspace with the user as Owner. The user row is locked so the cap cannot be raced. */
  createWorkspace(userId: string, tenant: Omit<TenantInsert, 'id'>, maxOwned: number) {
    return this.db.platform.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const [owned] = await tx
        .select({ n: count() })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner')));
      if ((owned?.n ?? 0) >= maxOwned) throw new AppError('WORKSPACE_LIMIT_REACHED');
      const [created] = await tx
        .insert(tenants)
        .values({
          ...tenant,
          planId: sql`(select id from plans where code = 'beta')`,
          // Creating a workspace accepts the current legal version (M1-32, shown in the dialog).
          termsVersion: LEGAL_VERSION,
          termsAcceptedAt: sql`now()`,
          termsAcceptedBy: userId,
        })
        .returning();
      await tx.insert(memberships).values({ userId, tenantId: created!.id, role: 'owner' });
      return created!;
    });
  }

  findTenant(tenantId: string) {
    return this.db.platform.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  }

  async updateTenant(
    tenantId: string,
    changes: Partial<
      Pick<TenantInsert, 'name' | 'timezone' | 'agentsSeeAllConversations' | 'assignOnReply'>
    >,
  ) {
    if (Object.keys(changes).length === 0) return this.findTenant(tenantId);
    const [row] = await this.db.platform
      .update(tenants)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(tenants.id, tenantId))
      .returning();
    return row;
  }

  // --- members --------------------------------------------------------------------------------

  listMembers(tenantId: string) {
    return this.db.platform
      .select({
        id: memberships.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        role: memberships.role,
        joinedAt: memberships.createdAt,
        availability: memberships.availability,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')))
      .orderBy(asc(memberships.createdAt));
  }

  memberNames(tenantId: string, membershipIds: string[]) {
    return this.db.platform
      .select({ id: memberships.id, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, tenantId), inArray(memberships.id, membershipIds)));
  }

  /** Whether the workspace has a second member or any invitation, open or not (M1-28 checklist). */
  async teamStarted(tenantId: string): Promise<boolean> {
    const [members] = await this.db.platform
      .select({ n: count() })
      .from(memberships)
      .where(eq(memberships.tenantId, tenantId));
    if ((members?.n ?? 0) > 1) return true;
    const invited = await this.db.platform
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.tenantId, tenantId))
      .limit(1);
    return invited.length > 0;
  }

  /** Active members by membership id, with what shapes their permissions (M1-21 mentions). */
  activeMembers(tenantId: string, membershipIds: string[]) {
    return this.db.platform
      .select({
        id: memberships.id,
        name: users.name,
        role: memberships.role,
        agentsSeeAllConversations: tenants.agentsSeeAllConversations,
        notificationPreferences: memberships.notificationPreferences,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          inArray(memberships.id, membershipIds),
          eq(memberships.status, 'active'),
        ),
      );
  }

  /** Every active member of a workspace, with what shapes their notifications (M1-29). */
  activeMembersOfTenant(tenantId: string) {
    return this.db.platform
      .select({
        id: memberships.id,
        role: memberships.role,
        agentsSeeAllConversations: tenants.agentsSeeAllConversations,
        notificationPreferences: memberships.notificationPreferences,
      })
      .from(memberships)
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')));
  }

  async notificationPreferences(tenantId: string, membershipId: string) {
    const [row] = await this.db.platform
      .select({ value: memberships.notificationPreferences })
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.id, membershipId)))
      .limit(1);
    return row?.value ?? {};
  }

  /** One switch, in one statement, so two tabs changing different switches both win. */
  async setNotificationPreference(
    tenantId: string,
    membershipId: string,
    event: string,
    channel: string,
    enabled: boolean,
  ) {
    const [row] = await this.db.platform
      .update(memberships)
      .set({
        notificationPreferences: sql`${memberships.notificationPreferences} || jsonb_build_object(${event}::text, coalesce(${memberships.notificationPreferences} -> ${event}::text, '{}'::jsonb) || jsonb_build_object(${channel}::text, ${enabled}::boolean))`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.id, membershipId)))
      .returning({ value: memberships.notificationPreferences });
    return row?.value ?? {};
  }

  findMember(tenantId: string, memberId: string) {
    return this.db.platform.query.memberships.findFirst({
      where: and(eq(memberships.tenantId, tenantId), eq(memberships.id, memberId)),
    });
  }

  findMembershipOfUser(tenantId: string, userId: string) {
    return this.db.platform.query.memberships.findFirst({
      where: and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)),
    });
  }

  async updateMemberRole(memberId: string, role: MembershipRole): Promise<void> {
    await this.db.platform
      .update(memberships)
      .set({ role, updatedAt: new Date() })
      .where(eq(memberships.id, memberId));
  }

  async setAvailability(memberId: string, availability: AvailabilityStatus): Promise<void> {
    await this.db.platform
      .update(memberships)
      .set({ availability, updatedAt: new Date() })
      .where(eq(memberships.id, memberId));
  }

  async deleteMember(memberId: string): Promise<void> {
    await this.db.platform.delete(memberships).where(eq(memberships.id, memberId));
  }

  /** Swap roles atomically: the old Owner becomes Admin first (one Owner per workspace index). */
  async transferOwnership(fromMemberId: string, toMemberId: string): Promise<void> {
    await this.db.platform.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(memberships)
        .set({ role: 'admin', updatedAt: now })
        .where(eq(memberships.id, fromMemberId));
      await tx
        .update(memberships)
        .set({ role: 'owner', updatedAt: now })
        .where(eq(memberships.id, toMemberId));
    });
  }

  // --- invitations ----------------------------------------------------------------------------

  /**
   * A new invite replaces any open one for the same email in this workspace. The workspace row is
   * locked so two invites cannot both take the last seat (M1-31).
   */
  createInvitation(
    row: {
      tenantId: string;
      email: string;
      role: InvitationRole;
      tokenHash: string;
      expiresAt: Date;
      invitedBy: string;
    },
    memberLimit: number,
  ) {
    return this.db.platform.transaction(async (tx) => {
      const now = new Date();
      await lockTenant(tx, row.tenantId);
      if ((await seatsTaken(tx, row.tenantId, now, row.email)) >= memberLimit) {
        throw new AppError('PLAN_LIMIT_REACHED', { message: membersLimitMessage(memberLimit) });
      }
      await tx
        .update(invitations)
        .set({ revokedAt: now, updatedAt: now })
        .where(
          and(
            eq(invitations.tenantId, row.tenantId),
            eq(invitations.email, row.email),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        );
      const [created] = await tx.insert(invitations).values(row).returning();
      return created!;
    });
  }

  listOpenInvitations(tenantId: string, now: Date) {
    return this.db.platform
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.tenantId, tenantId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
          gt(invitations.expiresAt, now),
        ),
      )
      .orderBy(asc(invitations.createdAt));
  }

  findOpenInvitation(tenantId: string, invitationId: string) {
    return this.db.platform.query.invitations.findFirst({
      where: and(
        eq(invitations.tenantId, tenantId),
        eq(invitations.id, invitationId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    });
  }

  async revokeInvitation(invitationId: string): Promise<void> {
    const now = new Date();
    await this.db.platform
      .update(invitations)
      .set({ revokedAt: now, updatedAt: now })
      .where(eq(invitations.id, invitationId));
  }

  async renewInvitation(invitationId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.db.platform
      .update(invitations)
      .set({ tokenHash, expiresAt, updatedAt: new Date() })
      .where(eq(invitations.id, invitationId));
  }

  /** An invite that can still be accepted: not used, not revoked, not expired. */
  findUsableInvitation(tokenHash: string, now: Date) {
    return this.db.platform.query.invitations.findFirst({
      where: and(
        eq(invitations.tokenHash, tokenHash),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, now),
      ),
    });
  }

  /**
   * Accept atomically: mark the invite used (only if still usable), optionally create the user,
   * and add the membership. Returns null when someone else used the invite first.
   */
  acceptInvitation(input: {
    invitationId: string;
    now: Date;
    existingUserId?: string;
    newUser?: { name: string; email: string; passwordHash: string };
    /** The workspace's member limit (M1-31): a full workspace refuses and leaves the invite. */
    memberLimit: number;
  }) {
    return this.db.platform.transaction(async (tx) => {
      const [invite] = await tx
        .update(invitations)
        .set({ acceptedAt: input.now, updatedAt: input.now })
        .where(
          and(
            eq(invitations.id, input.invitationId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
            gt(invitations.expiresAt, input.now),
          ),
        )
        .returning();
      if (!invite) return null;
      await lockTenant(tx, invite.tenantId);
      const alreadyMember =
        input.existingUserId !== undefined &&
        (await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.tenantId, invite.tenantId),
              eq(memberships.userId, input.existingUserId),
              eq(memberships.status, 'active'),
            ),
          )
          .limit(1)
          .then((r) => r.length > 0));
      if (!alreadyMember && (await activeMembers(tx, invite.tenantId)) >= input.memberLimit) {
        throw new AppError('PLAN_LIMIT_REACHED', { message: WORKSPACE_FULL_MESSAGE });
      }
      let user: typeof users.$inferSelect | undefined;
      if (input.newUser) {
        [user] = await tx
          .insert(users)
          .values({ ...input.newUser, emailVerifiedAt: input.now, lastTenantId: invite.tenantId })
          .returning();
      } else {
        [user] = await tx
          .update(users)
          .set({ lastTenantId: invite.tenantId })
          .where(eq(users.id, input.existingUserId!))
          .returning();
      }
      await tx
        .insert(memberships)
        .values({ userId: user!.id, tenantId: invite.tenantId, role: invite.role })
        .onConflictDoNothing();
      return { invite, user: user! };
    });
  }

  // --- limits (M1-31) -------------------------------------------------------------------------

  /** What counts towards each limit: seats (members + open invitations) and live channels. */
  async usage(tenantId: string, userId: string, now: Date): Promise<LimitUsage> {
    const [members, byType] = await Promise.all([
      seatsTaken(this.db.platform, tenantId, now),
      this.db.withTenant(tenantId, userId, (tx) =>
        tx
          .select({ type: channels.type, n: count() })
          .from(channels)
          .where(and(eq(channels.tenantId, tenantId), ne(channels.status, 'disconnected')))
          .groupBy(channels.type),
      ),
    ]);
    const of = (type: string) => byType.find((r) => r.type === type)?.n ?? 0;
    return {
      members,
      whatsapp: of('whatsapp'),
      messenger: of('messenger'),
      instagram: of('instagram'),
    };
  }
}

type Tx = Parameters<Parameters<PlatformDb['transaction']>[0]>[0];

/** Serialise seat changes within one workspace (SELECT … FOR UPDATE on the tenant row). */
async function lockTenant(tx: Tx, tenantId: string): Promise<void> {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('update');
}

async function activeMembers(tx: Tx | PlatformDb, tenantId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')));
  return row?.n ?? 0;
}

/**
 * Seats: active members plus open invitations (plan §4.2 counts Owner + Admin + Agent). An open
 * invite to `replacingEmail` is not counted, because the new invite replaces it.
 */
async function seatsTaken(
  tx: Tx | PlatformDb,
  tenantId: string,
  now: Date,
  replacingEmail?: string,
): Promise<number> {
  const [open] = await tx
    .select({ n: count() })
    .from(invitations)
    .where(
      and(
        eq(invitations.tenantId, tenantId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, now),
        replacingEmail ? sql`lower(${invitations.email}) <> lower(${replacingEmail})` : undefined,
      ),
    );
  return (await activeMembers(tx, tenantId)) + (open?.n ?? 0);
}
