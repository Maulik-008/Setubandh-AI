import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  LIMIT_KEYS,
  limitsSchema,
  type AdminTenantLimit,
  type LimitKey,
  type Limits,
} from '@setubandh/shared';
import type { Redis } from 'ioredis';
import { CLOCK, type Clock } from '../../core/clock';
import { VALKEY } from '../../core/valkey';
import { BillingRepository, type OverrideRow } from './billing.repository';

/** Effective entitlements are cached for 60 seconds (requirements §5.4). */
export const ENTITLEMENTS_TTL_MS = 60_000;
const cacheKey = (tenantId: string) => `entitlements:${tenantId}`;

interface Cached {
  /** Clock time the limits were read, so staleness follows the app clock (and tests' fake one). */
  at: number;
  limits: Limits;
}

/**
 * A tenant's effective limits: the plan's limits with its unexpired admin overrides (plan §6.5).
 * Admin writes invalidate the cache, so a change applies at once; the 60-second bound covers
 * every other change (an override expiring, a plan edited in the database).
 */
@Injectable()
export class EntitlementsService {
  constructor(
    private readonly repo: BillingRepository,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async limits(tenantId: string): Promise<Limits> {
    const now = this.clock.now().getTime();
    // The cache only saves a query: without Valkey the limits come from the database.
    const raw = await this.valkey.get(cacheKey(tenantId)).catch(() => null);
    if (raw) {
      const cached = JSON.parse(raw) as Cached;
      const parsed = limitsSchema.safeParse(cached.limits);
      if (parsed.success && now - cached.at < ENTITLEMENTS_TTL_MS && now >= cached.at) {
        return parsed.data;
      }
    }
    const limits = (await this.read(tenantId)).effective;
    const value: Cached = { at: now, limits };
    await this.valkey
      .set(cacheKey(tenantId), JSON.stringify(value), 'PX', ENTITLEMENTS_TTL_MS)
      .catch(() => undefined);
    return limits;
  }

  async invalidate(tenantId: string): Promise<void> {
    await this.valkey.del(cacheKey(tenantId));
  }

  /** Plan value, override and effective value per limit, for Admin lite (never cached). */
  async overview(tenantId: string): Promise<AdminTenantLimit[]> {
    const { plan, overrides, effective } = await this.read(tenantId);
    return LIMIT_KEYS.map((key) => {
      const o = overrides.get(key);
      return {
        key,
        plan: plan[key],
        override: o
          ? { value: o.value, reason: o.reason, expiresAt: o.expiresAt?.toISOString() ?? null }
          : null,
        effective: effective[key],
      };
    });
  }

  /** Apply an admin's changes and drop the cache; returns the overview before and after. */
  async setOverrides(input: {
    tenantId: string;
    changes: Partial<Record<LimitKey, number | null>>;
    expiresAt: Date | null;
    reason: string;
    adminId: string;
  }): Promise<{ before: AdminTenantLimit[]; after: AdminTenantLimit[] }> {
    const before = await this.overview(input.tenantId);
    await this.repo.writeOverrides(input);
    await this.invalidate(input.tenantId);
    return { before, after: await this.overview(input.tenantId) };
  }

  private async read(tenantId: string) {
    const now = this.clock.now();
    const [plan, rows] = await Promise.all([
      this.repo.planLimits(tenantId),
      this.repo.activeOverrides(tenantId, now),
    ]);
    if (!plan) throw new AppError('NOT_FOUND');
    const overrides = new Map<LimitKey, OverrideRow>(rows.map((r) => [r.key, r]));
    const effective = { ...plan };
    for (const [key, o] of overrides) effective[key] = o.value;
    return { plan, overrides, effective };
  }
}
