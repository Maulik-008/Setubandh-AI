import type { LimitKey } from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import type { AuthTestApp } from './auth-app';

/**
 * Override one of a workspace's beta limits (M1-31) straight in the database, for suites that
 * share one workspace across more members or channels than the beta plan allows. Run it before
 * the workspace's limits are first read, or advance the clock past the 60-second cache.
 */
export async function overrideLimit(
  t: AuthTestApp,
  tenantId: string,
  key: LimitKey,
  value: number,
): Promise<void> {
  await adminQuery(
    t.db.adminUrl,
    `INSERT INTO entitlement_overrides (tenant_id, key, value, reason) VALUES ($1, $2, $3, 'test suite')
     ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value`,
    [tenantId, key, value],
  );
}
