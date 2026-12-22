import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  entitlementOverrides,
  eq,
  gt,
  inArray,
  isNull,
  or,
  plans,
  sql,
  tenants,
  type Database,
} from '@setubandh/db';
import type { LimitKey, Limits } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

export interface OverrideRow {
  key: LimitKey;
  value: number;
  reason: string;
  expiresAt: Date | null;
}

/** Platform scope (requirements §11.2): plans and per-tenant overrides. */
@Injectable()
export class BillingRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The tenant's plan limits; the beta plan when the tenant has none. Null for no tenant. */
  async planLimits(tenantId: string): Promise<Limits | null> {
    const [row] = await this.db.platform
      .select({ limits: plans.limits })
      .from(tenants)
      .innerJoin(
        plans,
        sql`${plans.id} = coalesce(${tenants.planId}, (select id from plans where code = 'beta'))`,
      )
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return row?.limits ?? null;
  }

  /** Overrides in force at `now` (no expiry, or expiring later). */
  activeOverrides(tenantId: string, now: Date): Promise<OverrideRow[]> {
    return this.db.platform
      .select({
        key: sql<LimitKey>`${entitlementOverrides.key}`,
        value: entitlementOverrides.value,
        reason: entitlementOverrides.reason,
        expiresAt: entitlementOverrides.expiresAt,
      })
      .from(entitlementOverrides)
      .where(
        and(
          eq(entitlementOverrides.tenantId, tenantId),
          or(isNull(entitlementOverrides.expiresAt), gt(entitlementOverrides.expiresAt, now)),
        ),
      );
  }

  /** Set (number) or remove (null) overrides in one transaction. */
  async writeOverrides(input: {
    tenantId: string;
    changes: Partial<Record<LimitKey, number | null>>;
    expiresAt: Date | null;
    reason: string;
    adminId: string;
  }): Promise<void> {
    const entries = Object.entries(input.changes) as [LimitKey, number | null][];
    const removed = entries.filter(([, v]) => v === null).map(([k]) => k);
    const set = entries.filter((e): e is [LimitKey, number] => e[1] !== null);
    await this.db.platform.transaction(async (tx) => {
      if (removed.length > 0) {
        await tx
          .delete(entitlementOverrides)
          .where(
            and(
              eq(entitlementOverrides.tenantId, input.tenantId),
              inArray(entitlementOverrides.key, removed),
            ),
          );
      }
      for (const [key, value] of set) {
        const row = {
          value,
          reason: input.reason,
          expiresAt: input.expiresAt,
          createdBy: input.adminId,
          updatedAt: new Date(),
        };
        await tx
          .insert(entitlementOverrides)
          .values({ tenantId: input.tenantId, key, ...row })
          .onConflictDoUpdate({
            target: [entitlementOverrides.tenantId, entitlementOverrides.key],
            set: row,
          });
      }
    });
  }
}
