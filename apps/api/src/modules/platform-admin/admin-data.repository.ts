import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  channels,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  memberships,
  messages,
  or,
  platformAdmins,
  platformAuditLogs,
  sql,
  tenants,
  users,
  webhookEvents,
  type Database,
  type SQL,
} from '@setubandh/db';
import type { MetaAssetIds, TenantStatus } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

/** A keyset position: the row's time as Postgres text (microseconds kept) and its id. */
export interface Position {
  at: string;
  id: string;
}

export type ChannelRow = typeof channels.$inferSelect;

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  createdAt: Date;
  cursorAt: string;
  ownerEmail: string | null;
  members: number;
}

export interface TenantActivity {
  channels: number;
  messagesLast7Days: number;
  lastActiveAt: Date | null;
}

export interface WebhookRow {
  id: string;
  createdAt: Date;
  cursorAt: string;
  tenantId: string | null;
  tenantName: string | null;
  externalIds: MetaAssetIds;
  processedAt: Date | null;
  error: string | null;
}

export interface AuditRow {
  id: string;
  cursorAt: string;
  adminId: string;
  adminEmail: string | null;
  tenantId: string | null;
  tenantName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  createdAt: Date;
}

/** Newer-first keyset: rows strictly after `after` in (time desc, id desc) order. */
const before = (time: SQL, id: SQL, after?: Position) =>
  after ? sql`(${time}, ${id}) < (${after.at}::timestamptz, ${after.id}::uuid)` : undefined;

/**
 * Admin lite reads (M1-30). Platform tables are read directly (platform scope); tenant tables only
 * through `withTenant`, one short transaction per tenant: the admin module has no BYPASSRLS path.
 */
@Injectable()
export class AdminDataRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // --- Tenants ----------------------------------------------------------------------------------

  async tenantsPage(
    filter: { q?: string; status?: TenantStatus },
    limit: number,
    after?: Position,
  ): Promise<TenantRow[]> {
    const owner = this.db.platform
      .select({ tenantId: memberships.tenantId, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.role, 'owner'))
      .as('owner');
    const pattern = filter.q ? `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    return this.db.platform
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
        createdAt: tenants.createdAt,
        cursorAt: sql<string>`${tenants.createdAt}::text`,
        ownerEmail: owner.email,
        members: sql<number>`(SELECT count(*)::int FROM ${memberships}
          WHERE ${memberships.tenantId} = ${tenants.id} AND ${memberships.status} = 'active')`,
      })
      .from(tenants)
      .leftJoin(owner, eq(owner.tenantId, tenants.id))
      .where(
        and(
          filter.status ? eq(tenants.status, filter.status) : undefined,
          pattern
            ? or(
                ilike(tenants.name, pattern),
                ilike(tenants.slug, pattern),
                ilike(owner.email, pattern),
              )
            : undefined,
          before(sql`${tenants.createdAt}`, sql`${tenants.id}`, after),
        ),
      )
      .orderBy(desc(tenants.createdAt), desc(tenants.id))
      .limit(limit);
  }

  /** Channel and message figures for one tenant, read inside its own RLS scope. */
  async activity(tenantId: string, since: Date): Promise<TenantActivity> {
    return this.db.withTenant(tenantId, null, async (tx) => {
      const [channelCount] = await tx
        .select({ n: count() })
        .from(channels)
        .where(eq(channels.tenantId, tenantId));
      const [recent] = await tx
        .select({ n: count() })
        .from(messages)
        .where(and(eq(messages.tenantId, tenantId), gte(messages.createdAt, since)));
      const [newest] = await tx
        .select({ at: messages.createdAt })
        .from(messages)
        .where(eq(messages.tenantId, tenantId))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      return {
        channels: channelCount?.n ?? 0,
        messagesLast7Days: recent?.n ?? 0,
        lastActiveAt: newest?.at ?? null,
      };
    });
  }

  async tenant(id: string) {
    const [row] = await this.db.platform.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    return row ?? null;
  }

  async members(tenantId: string) {
    return this.db.platform
      .select({
        membershipId: memberships.id,
        name: users.name,
        email: users.email,
        role: memberships.role,
        status: memberships.status,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.tenantId, tenantId))
      .orderBy(memberships.createdAt);
  }

  async channelsOf(tenantId: string): Promise<ChannelRow[]> {
    return this.db.withTenant(tenantId, null, (tx) =>
      tx.select().from(channels).where(eq(channels.tenantId, tenantId)).orderBy(channels.createdAt),
    );
  }

  /** Every tenant id, for the channel health sweep (beta scale: hundreds). */
  async tenantIds(): Promise<{ id: string; name: string }[]> {
    return this.db.platform
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .orderBy(tenants.name);
  }

  /**
   * Suspends or unsuspends in one statement, guarded by the current status so two admins cannot
   * both win. Returns the row before and after, or null when the guard did not match.
   */
  async setSuspended(
    id: string,
    suspend: boolean,
  ): Promise<{ before: TenantStatus; after: TenantStatus } | null> {
    return this.db.platform.transaction(async (tx) => {
      const [current] = await tx
        .select({ status: tenants.status, previous: tenants.statusBeforeSuspend })
        .from(tenants)
        .where(eq(tenants.id, id))
        .for('update');
      if (!current) return null;
      const isSuspended = current.status === 'suspended';
      if (suspend === isSuspended) return null;
      const next: TenantStatus = suspend ? 'suspended' : (current.previous ?? 'active');
      await tx
        .update(tenants)
        .set({
          status: next,
          statusBeforeSuspend: suspend ? current.status : null,
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, id));
      return { before: current.status, after: next };
    });
  }

  async setNote(id: string, note: string | null): Promise<{ before: string | null } | null> {
    return this.db.platform.transaction(async (tx) => {
      const [current] = await tx
        .select({ note: tenants.internalNote })
        .from(tenants)
        .where(eq(tenants.id, id))
        .for('update');
      if (!current) return null;
      await tx
        .update(tenants)
        .set({ internalNote: note, updatedAt: new Date() })
        .where(eq(tenants.id, id));
      return { before: current.note };
    });
  }

  // --- Webhook events ---------------------------------------------------------------------------

  async webhooksPage(
    filter: {
      tenantId?: string;
      unrouted?: boolean;
      assetId?: string;
      from?: string;
      to?: string;
    },
    limit: number,
    after?: Position,
  ): Promise<WebhookRow[]> {
    return this.db.platform
      .select({
        id: webhookEvents.id,
        createdAt: webhookEvents.createdAt,
        cursorAt: sql<string>`${webhookEvents.createdAt}::text`,
        tenantId: webhookEvents.tenantId,
        tenantName: tenants.name,
        externalIds: webhookEvents.externalIds,
        processedAt: webhookEvents.processedAt,
        error: webhookEvents.error,
      })
      .from(webhookEvents)
      .leftJoin(tenants, eq(tenants.id, webhookEvents.tenantId))
      .where(this.webhookFilter(filter, after))
      .orderBy(desc(webhookEvents.createdAt), desc(webhookEvents.id))
      .limit(limit);
  }

  private webhookFilter(
    filter: { tenantId?: string; unrouted?: boolean; assetId?: string; from?: string; to?: string },
    after?: Position,
  ) {
    return and(
      filter.tenantId ? eq(webhookEvents.tenantId, filter.tenantId) : undefined,
      filter.unrouted === true ? isNull(webhookEvents.tenantId) : undefined,
      filter.unrouted === false ? sql`${webhookEvents.tenantId} IS NOT NULL` : undefined,
      // Any route type: the asset id appears in one of the arrays of `external_ids`.
      filter.assetId
        ? sql`EXISTS (SELECT 1 FROM jsonb_each(${webhookEvents.externalIds}) AS e(k, v)
            WHERE e.v ? ${filter.assetId})`
        : undefined,
      filter.from ? gte(webhookEvents.createdAt, new Date(filter.from)) : undefined,
      filter.to ? sql`${webhookEvents.createdAt} < ${new Date(filter.to)}` : undefined,
      before(sql`${webhookEvents.createdAt}`, sql`${webhookEvents.id}`, after),
    );
  }

  async webhook(id: string) {
    const [row] = await this.db.platform
      .select({
        id: webhookEvents.id,
        createdAt: webhookEvents.createdAt,
        tenantId: webhookEvents.tenantId,
        tenantName: tenants.name,
        externalIds: webhookEvents.externalIds,
        processedAt: webhookEvents.processedAt,
        error: webhookEvents.error,
        payload: webhookEvents.payload,
      })
      .from(webhookEvents)
      .leftJoin(tenants, eq(tenants.id, webhookEvents.tenantId))
      .where(eq(webhookEvents.id, id))
      .limit(1);
    return row ?? null;
  }

  /** The ids of these events that exist (unknown ids are dropped). */
  async existingWebhookIds(ids: string[]): Promise<string[]> {
    const rows = await this.db.platform
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(inArray(webhookEvents.id, ids));
    return rows.map((r) => r.id);
  }

  /** Events in [from, to), oldest first, at most `limit` (the caller asks for one more). */
  async webhookIdsInRange(
    range: { from: string; to: string; tenantId?: string },
    limit: number,
  ): Promise<string[]> {
    const rows = await this.db.platform
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(this.webhookFilter({ from: range.from, to: range.to, tenantId: range.tenantId }))
      .orderBy(webhookEvents.createdAt, webhookEvents.id)
      .limit(limit);
    return rows.map((r) => r.id);
  }

  // --- Audit ------------------------------------------------------------------------------------

  async auditPage(
    filter: { tenantId?: string; action?: string },
    limit: number,
    after?: Position,
  ): Promise<AuditRow[]> {
    return this.db.platform
      .select({
        id: platformAuditLogs.id,
        cursorAt: sql<string>`${platformAuditLogs.createdAt}::text`,
        adminId: platformAuditLogs.adminId,
        adminEmail: platformAdmins.email,
        tenantId: platformAuditLogs.tenantId,
        tenantName: tenants.name,
        action: platformAuditLogs.action,
        targetType: platformAuditLogs.targetType,
        targetId: platformAuditLogs.targetId,
        before: platformAuditLogs.before,
        after: platformAuditLogs.after,
        reason: platformAuditLogs.reason,
        createdAt: platformAuditLogs.createdAt,
      })
      .from(platformAuditLogs)
      .leftJoin(platformAdmins, eq(platformAdmins.id, platformAuditLogs.adminId))
      .leftJoin(tenants, eq(tenants.id, platformAuditLogs.tenantId))
      .where(
        and(
          filter.tenantId ? eq(platformAuditLogs.tenantId, filter.tenantId) : undefined,
          filter.action ? eq(platformAuditLogs.action, filter.action) : undefined,
          before(sql`${platformAuditLogs.createdAt}`, sql`${platformAuditLogs.id}`, after),
        ),
      )
      .orderBy(desc(platformAuditLogs.createdAt), desc(platformAuditLogs.id))
      .limit(limit);
  }
}
