import { describe, expect, it } from 'vitest';
import {
  ADMIN_PERMISSIONS,
  adminCan,
  adminLoginRequestSchema,
  adminReplayRequestSchema,
  adminSuspendRequestSchema,
  metaEventJobSchema,
} from '../src';

describe('admin lite contracts (M1-30)', () => {
  it('requirements §6.3: only a super admin suspends or replays; finance only views tenants and audit', () => {
    for (const p of ADMIN_PERMISSIONS) expect(adminCan('super_admin', p)).toBe(true);
    expect(adminCan('support', 'tenants.suspend')).toBe(false);
    expect(adminCan('support', 'webhooks.replay')).toBe(false);
    expect(adminCan('support', 'webhooks.view')).toBe(true);
    expect(ADMIN_PERMISSIONS.filter((p) => adminCan('finance', p))).toEqual([
      'tenants.view',
      'audit.view',
    ]);
  });

  it('sign-in always needs a 6-digit code', () => {
    const base = { email: 'Ops@Example.com', password: 'x' };
    expect(adminLoginRequestSchema.safeParse(base).success).toBe(false);
    expect(adminLoginRequestSchema.safeParse({ ...base, code: '12345' }).success).toBe(false);
    expect(adminLoginRequestSchema.parse({ ...base, code: '123456' }).email).toBe(
      'ops@example.com',
    );
  });

  it('every change carries a reason', () => {
    expect(adminSuspendRequestSchema.safeParse({}).success).toBe(false);
    expect(adminSuspendRequestSchema.safeParse({ reason: '  ' }).success).toBe(false);
    expect(adminSuspendRequestSchema.safeParse({ reason: 'Spam reports' }).success).toBe(true);
  });

  it('replay takes ids (1..100) or a time range that ends after it starts', () => {
    const id = '01900000-0000-7000-8000-000000000001';
    expect(adminReplayRequestSchema.safeParse({ ids: [id], reason: 'Lost event' }).success).toBe(
      true,
    );
    expect(adminReplayRequestSchema.safeParse({ ids: [], reason: 'Lost event' }).success).toBe(
      false,
    );
    const range = { from: '2026-12-20T10:00:00.000Z', to: '2026-12-20T09:00:00.000Z' };
    expect(adminReplayRequestSchema.safeParse({ ...range, reason: 'Outage' }).success).toBe(false);
    expect(
      adminReplayRequestSchema.safeParse({ from: range.to, to: range.from, reason: 'Outage' })
        .success,
    ).toBe(true);
  });

  it('a meta.event job may be a replay', () => {
    const id = '01900000-0000-7000-8000-000000000001';
    expect(metaEventJobSchema.parse({ webhookEventId: id, replay: true }).replay).toBe(true);
    expect(metaEventJobSchema.parse({ webhookEventId: id }).replay).toBeUndefined();
  });
});
