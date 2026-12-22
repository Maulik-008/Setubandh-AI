import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ADMIN_CHANNEL_ISSUES,
  ADMIN_PAGE_SIZE,
  ADMIN_REPLAY_MAX,
  ADMIN_TOKEN_WARNING_DAYS,
  AppError,
  type AdminAuditEntry,
  type AdminAuditList,
  type AdminAuditQuery,
  type AdminChannelHealth,
  type AdminChannelIssue,
  type AdminNoteRequest,
  type AdminReplayRequest,
  type AdminReplayResponse,
  type AdminSetLimitsRequest,
  type AdminTenantLimit,
  type AdminTenantDetail,
  type AdminTenantList,
  type AdminTenantListQuery,
  type AdminTenantRow,
  type AdminWebhookDetail,
  type AdminWebhookList,
  type AdminWebhookListQuery,
} from '@setubandh/shared';
import { CLOCK, type Clock } from '../../core/clock';
import { PlatformAuditService } from '../audit';
import { EntitlementsService } from '../billing';
import { toChannelResponse } from '../channels';
import { AdminDataRepository, type AuditRow, type ChannelRow } from './admin-data.repository';
import { decodeCursor, paged } from './admin-paging';
import type { CurrentAdminContext } from './admin.guard';
import { ADMIN_REPLAY_QUEUE, type AdminReplayQueue } from './replay.queue';

const DAY_MS = 24 * 3600 * 1000;
const RECENT_ACTIONS = 20;

const toAuditEntry = (r: AuditRow): AdminAuditEntry => ({
  id: r.id,
  adminId: r.adminId,
  adminEmail: r.adminEmail,
  tenantId: r.tenantId,
  tenantName: r.tenantName,
  action: r.action,
  targetType: r.targetType,
  targetId: r.targetId,
  before: r.before,
  after: r.after,
  reason: r.reason,
  createdAt: r.createdAt.toISOString(),
});

/** The issues an admin should see for a channel; empty when it is healthy. */
export function channelIssues(c: ChannelRow, now: Date): AdminChannelIssue[] {
  const issues: AdminChannelIssue[] = [];
  if (c.status === 'needs_attention') issues.push('needs_attention');
  if (c.status === 'disconnected') issues.push('disconnected');
  if (
    c.status !== 'disconnected' &&
    c.tokenExpiresAt &&
    c.tokenExpiresAt.getTime() - now.getTime() < ADMIN_TOKEN_WARNING_DAYS * DAY_MS
  )
    issues.push('token_expiring');
  const quality =
    c.type === 'whatsapp' ? (c.externalMeta as { quality?: string } | null)?.quality : undefined;
  if (c.status !== 'disconnected' && (quality === 'YELLOW' || quality === 'RED'))
    issues.push('quality_low');
  return ADMIN_CHANNEL_ISSUES.filter((i) => issues.includes(i));
}

/**
 * Admin lite (M1-30): tenants, webhook events, channel health and the platform audit log. Every
 * change carries a reason and writes one platform audit entry. Payloads are returned to the admin
 * and never logged (rule 7).
 */
@Injectable()
export class AdminDataService {
  private readonly logger = new Logger(AdminDataService.name);

  constructor(
    private readonly repo: AdminDataRepository,
    private readonly audit: PlatformAuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ADMIN_REPLAY_QUEUE) private readonly replayQueue: AdminReplayQueue,
  ) {}

  // --- Tenants ----------------------------------------------------------------------------------

  async tenants(query: AdminTenantListQuery): Promise<AdminTenantList> {
    const rows = await this.repo.tenantsPage(
      { q: query.q || undefined, status: query.status },
      ADMIN_PAGE_SIZE + 1,
      decodeCursor(query.cursor),
    );
    const { page, nextCursor } = paged(rows);
    const since = new Date(this.clock.now().getTime() - 7 * DAY_MS);
    const items: AdminTenantRow[] = [];
    // One short RLS-scoped transaction per tenant, in turn (at most 50), not all at once.
    for (const t of page) {
      const activity = await this.repo.activity(t.id, since);
      items.push({
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        createdAt: t.createdAt.toISOString(),
        ownerEmail: t.ownerEmail,
        members: t.members,
        channels: activity.channels,
        messagesLast7Days: activity.messagesLast7Days,
        lastActiveAt: activity.lastActiveAt?.toISOString() ?? null,
      });
    }
    return { items, nextCursor };
  }

  async tenant(id: string): Promise<AdminTenantDetail> {
    const tenant = await this.repo.tenant(id);
    if (!tenant) throw new AppError('NOT_FOUND');
    const [members, channelRows, actions, limits] = await Promise.all([
      this.repo.members(id),
      this.repo.channelsOf(id),
      this.repo.auditPage({ tenantId: id }, RECENT_ACTIONS),
      this.entitlements.overview(id),
    ]);
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      country: tenant.country,
      currency: tenant.currency,
      timezone: tenant.timezone,
      createdAt: tenant.createdAt.toISOString(),
      internalNote: tenant.internalNote,
      members: members.map((m) => ({
        membershipId: m.membershipId,
        name: m.name,
        email: m.email,
        role: m.role,
        status: m.status,
      })),
      channels: channelRows.map(toChannelResponse),
      recentActions: actions.map(toAuditEntry),
      limits,
    };
  }

  /** Beta limit overrides (M1-31): apply at once (the entitlement cache is dropped). */
  async setLimits(
    admin: CurrentAdminContext,
    id: string,
    body: AdminSetLimitsRequest,
  ): Promise<AdminTenantDetail> {
    if (!(await this.repo.tenant(id))) throw new AppError('NOT_FOUND');
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    if (expiresAt && expiresAt <= this.clock.now()) {
      throw new AppError('VALIDATION_FAILED', {
        details: { fields: { expiresAt: 'Choose a date in the future.' } },
      });
    }
    const { before, after } = await this.entitlements.setOverrides({
      tenantId: id,
      changes: body.limits,
      expiresAt,
      reason: body.reason,
      adminId: admin.id,
    });
    await this.audit.record({
      adminId: admin.id,
      tenantId: id,
      action: 'tenant.change_limits',
      target: { type: 'tenant', id },
      before: limitsForAudit(before),
      after: limitsForAudit(after),
      reason: body.reason,
      ip: admin.ip,
    });
    return this.tenant(id);
  }

  async setSuspended(
    admin: CurrentAdminContext,
    id: string,
    suspend: boolean,
    reason: string,
  ): Promise<AdminTenantDetail> {
    const changed = await this.repo.setSuspended(id, suspend);
    if (!changed) {
      if (!(await this.repo.tenant(id))) throw new AppError('NOT_FOUND');
      throw new AppError('CONFLICT', {
        message: suspend
          ? 'This workspace is already suspended.'
          : 'This workspace is not suspended.',
      });
    }
    await this.audit.record({
      adminId: admin.id,
      tenantId: id,
      action: suspend ? 'tenant.suspend' : 'tenant.unsuspend',
      target: { type: 'tenant', id },
      before: { status: changed.before },
      after: { status: changed.after },
      reason,
      ip: admin.ip,
    });
    this.logger.log(
      { adminId: admin.id, tenantId: id, status: changed.after },
      suspend ? 'Workspace suspended' : 'Workspace unsuspended',
    );
    return this.tenant(id);
  }

  async setNote(
    admin: CurrentAdminContext,
    id: string,
    body: AdminNoteRequest,
  ): Promise<AdminTenantDetail> {
    const note = body.note.length > 0 ? body.note : null;
    const changed = await this.repo.setNote(id, note);
    if (!changed) throw new AppError('NOT_FOUND');
    await this.audit.record({
      adminId: admin.id,
      tenantId: id,
      action: 'tenant.note',
      target: { type: 'tenant', id },
      before: { note: changed.before },
      after: { note },
      reason: body.reason,
      ip: admin.ip,
    });
    return this.tenant(id);
  }

  // --- Webhook events ---------------------------------------------------------------------------

  async webhooks(query: AdminWebhookListQuery): Promise<AdminWebhookList> {
    const rows = await this.repo.webhooksPage(
      {
        tenantId: query.tenantId,
        unrouted: query.unrouted === undefined ? undefined : query.unrouted === 'true',
        assetId: query.assetId,
        from: query.from,
        to: query.to,
      },
      ADMIN_PAGE_SIZE + 1,
      decodeCursor(query.cursor),
    );
    const { page, nextCursor } = paged(rows);
    return {
      items: page.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        tenantId: r.tenantId,
        tenantName: r.tenantName,
        externalIds: r.externalIds,
        processedAt: r.processedAt?.toISOString() ?? null,
        error: r.error,
      })),
      nextCursor,
    };
  }

  async webhook(id: string): Promise<AdminWebhookDetail> {
    const r = await this.repo.webhook(id);
    if (!r) throw new AppError('NOT_FOUND');
    return {
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      tenantId: r.tenantId,
      tenantName: r.tenantName,
      externalIds: r.externalIds,
      processedAt: r.processedAt?.toISOString() ?? null,
      error: r.error,
      payload: r.payload,
    };
  }

  async replay(admin: CurrentAdminContext, body: AdminReplayRequest): Promise<AdminReplayResponse> {
    let ids: string[];
    let scope: Record<string, unknown>;
    if ('ids' in body) {
      ids = await this.repo.existingWebhookIds([...new Set(body.ids)]);
      if (ids.length === 0) throw new AppError('NOT_FOUND');
      scope = { ids };
    } else {
      ids = await this.repo.webhookIdsInRange(body, ADMIN_REPLAY_MAX + 1);
      if (ids.length > ADMIN_REPLAY_MAX) {
        throw new AppError('VALIDATION_FAILED', {
          message: `This range has more than ${ADMIN_REPLAY_MAX} events. Choose a shorter range.`,
          details: { fields: { to: `More than ${ADMIN_REPLAY_MAX} events.` } },
        });
      }
      scope = { from: body.from, to: body.to, tenantId: body.tenantId ?? null, ids };
    }
    if (ids.length > 0) await this.replayQueue.replay(ids);
    await this.audit.record({
      adminId: admin.id,
      tenantId: 'tenantId' in body ? body.tenantId : undefined,
      action: 'webhook.replay',
      target: ids.length === 1 ? { type: 'webhook_event', id: ids[0]! } : undefined,
      after: { ...scope, queued: ids.length },
      reason: body.reason,
      ip: admin.ip,
    });
    this.logger.log({ adminId: admin.id, queued: ids.length }, 'Webhook events replayed');
    return { queued: ids.length };
  }

  // --- Channel health ---------------------------------------------------------------------------

  async channelHealth(): Promise<AdminChannelHealth> {
    const now = this.clock.now();
    const items: AdminChannelHealth['items'] = [];
    for (const tenant of await this.repo.tenantIds()) {
      for (const c of await this.repo.channelsOf(tenant.id)) {
        const issues = channelIssues(c, now);
        if (issues.length === 0) continue;
        items.push({
          tenantId: tenant.id,
          tenantName: tenant.name,
          channelId: c.id,
          type: c.type,
          name: c.name,
          issues,
          channel: toChannelResponse(c),
        });
      }
    }
    return { items };
  }

  // --- Audit ------------------------------------------------------------------------------------

  async auditLog(query: AdminAuditQuery): Promise<AdminAuditList> {
    const rows = await this.repo.auditPage(
      { tenantId: query.tenantId, action: query.action },
      ADMIN_PAGE_SIZE + 1,
      decodeCursor(query.cursor),
    );
    const { page, nextCursor } = paged(rows);
    return { items: page.map(toAuditEntry), nextCursor };
  }
}

/** `{ whatsapp: { override: 2, effective: 2, expiresAt: null } }`, for the audit log. */
const limitsForAudit = (limits: AdminTenantLimit[]) =>
  Object.fromEntries(
    limits.map((l) => [
      l.key,
      {
        override: l.override?.value ?? null,
        effective: l.effective,
        expiresAt: l.override?.expiresAt ?? null,
      },
    ]),
  );
