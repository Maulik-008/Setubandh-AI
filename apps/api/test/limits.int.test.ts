import { randomUUID } from 'node:crypto';
import { createDatabase } from '@setubandh/db';
import { adminQuery } from '@setubandh/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openSandboxSignup } from '../src/modules/platform-admin';
import { adminLogin, createTestAdmin, type TestAdmin } from './support/admin';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-31 beta limits (entitlements with 60-second cache, admin overrides, member seats) and signup
// mode with invite codes, on real Postgres and Valkey.
const PASSWORD = 'correct horse battery staple';

interface Actor {
  email: string;
  token: string;
  workspaceId: string;
}

describe('beta limits and signup mode (M1-31)', () => {
  let t: AuthTestApp;
  let admin: TestAdmin;
  let adminToken: string;

  const ip = () => `10.92.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    actor: Actor | null,
    payload?: object,
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(actor
          ? { authorization: `Bearer ${actor.token}`, 'x-workspace-id': actor.workspaceId }
          : {}),
      },
    });
  const asAdmin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, token?: string) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token ?? adminToken}` },
    });
  const signup = (email: string, inviteCode?: string) =>
    call('POST', '/v1/auth/signup', null, {
      name: 'Shop Owner',
      email,
      password: PASSWORD,
      workspaceName: 'Shop',
      acceptedTerms: true,
      ...(inviteCode === undefined ? {} : { inviteCode }),
    });

  async function login(email: string): Promise<string> {
    const res = await call('POST', '/v1/auth/login', null, { email, password: PASSWORD });
    return res.json<{ accessToken: string }>().accessToken;
  }

  async function owner(): Promise<Actor> {
    const email = `${randomUUID()}@example.com`;
    expect((await signup(email)).statusCode).toBe(202);
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) });
    const token = await login(email);
    const list = await t.app.inject({
      method: 'GET',
      url: '/v1/workspaces',
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      email,
      token,
      workspaceId: list.json<{ workspaces: { id: string }[] }>().workspaces[0]!.id,
    };
  }

  const invite = (of: Actor, email = `${randomUUID()}@example.com`) =>
    call('POST', '/v1/invitations', of, { email, role: 'agent' });
  const acceptNew = (email: string) =>
    call('POST', '/v1/auth/accept-invite', null, {
      token: t.outbox.tokenFor(email),
      name: 'Agent',
      password: PASSWORD,
    });
  const limitsOf = async (a: Actor) =>
    (await call('GET', '/v1/workspace/limits', a)).json<{
      limits: Record<string, number>;
      usage: Record<string, number>;
    }>();
  const setLimits = (tenantId: string, body: object) =>
    asAdmin('POST', `/admin/tenants/${tenantId}/limits`, body);
  const setMode = (mode: 'open' | 'invite_code') =>
    asAdmin('PUT', '/admin/signup', { mode, reason: 'Pilot phase change' });

  beforeAll(async () => {
    t = await bootAuthApi();
    admin = await createTestAdmin(t);
  });
  // Tests move the clock past the 15-minute admin token, so sign in again for each.
  beforeEach(async () => {
    adminToken = (await adminLogin(t, admin)).token;
  });
  afterAll(async () => {
    await t?.close();
  });

  describe('beta plan and member seats', () => {
    it('a new workspace gets the beta limits from plan §4.2, with usage', async () => {
      const o = await owner();
      const res = await call('GET', '/v1/workspace/limits', o);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        limits: { members: 5, whatsapp: 1, messenger: 2, instagram: 2, historyMonths: 12 },
        usage: { members: 1, whatsapp: 0, messenger: 0, instagram: 0 },
      });
      const [row] = await adminQuery<{ code: string }>(
        t.db.adminUrl,
        `SELECT p.code FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1`,
        [o.workspaceId],
      );
      expect(row?.code).toBe('beta');
    });

    it('the 6th seat (members plus open invitations) is refused; replacing or revoking frees one', async () => {
      const o = await owner();
      const emails = [1, 2, 3, 4].map(() => `${randomUUID()}@example.com`);
      for (const email of emails) expect((await invite(o, email)).statusCode).toBe(201);
      expect((await limitsOf(o)).usage.members).toBe(5);

      const sixth = await invite(o);
      expect(sixth.statusCode).toBe(409);
      expect(sixth.json().error).toMatchObject({
        code: 'PLAN_LIMIT_REACHED',
        message: expect.stringContaining('5 members per workspace'),
      });
      // Re-inviting the same email replaces its open invite, so it takes no extra seat.
      expect((await invite(o, emails[0])).statusCode).toBe(201);

      const open = await call('GET', '/v1/invitations', o);
      const id = open
        .json<{ invitations: { id: string; email: string }[] }>()
        .invitations.find((i) => i.email === emails[1])!.id;
      expect((await call('DELETE', `/v1/invitations/${id}`, o)).statusCode).toBe(204);
      expect((await invite(o)).statusCode).toBe(201);
    });

    it('accepting into a full workspace is refused and leaves the invite usable', async () => {
      const o = await owner();
      const email = `${randomUUID()}@example.com`;
      expect((await invite(o, email)).statusCode).toBe(201);
      expect(
        (await setLimits(o.workspaceId, { limits: { members: 1 }, reason: 'Testing a full shop' }))
          .statusCode,
      ).toBe(200);

      const full = await acceptNew(email);
      expect(full.statusCode).toBe(409);
      expect(full.json().error.message).toBe(
        'This workspace is full. Ask its owner to make room, then open the link again.',
      );
      const [row] = await adminQuery<{ accepted_at: Date | null; users: string }>(
        t.db.adminUrl,
        `SELECT i.accepted_at, (SELECT count(*) FROM users WHERE email = $2)::text AS users
         FROM invitations i WHERE i.tenant_id = $1`,
        [o.workspaceId, email],
      );
      expect(row).toEqual({ accepted_at: null, users: '0' });

      await setLimits(o.workspaceId, { limits: { members: null }, reason: 'Back to the plan' });
      expect((await acceptNew(email)).statusCode).toBe(200);
      expect((await limitsOf(o)).usage.members).toBe(2);
    });
  });

  describe('entitlements cache and overrides', () => {
    it('AC: a limit changed outside admin applies after 60 seconds, not before', async () => {
      const o = await owner();
      expect((await limitsOf(o)).limits.members).toBe(5); // now cached
      await adminQuery(
        t.db.adminUrl,
        `INSERT INTO entitlement_overrides (tenant_id, key, value, reason) VALUES ($1, 'members', 7, 'direct')`,
        [o.workspaceId],
      );
      t.clock.advance(59_000);
      expect((await limitsOf(o)).limits.members).toBe(5);
      t.clock.advance(1_500);
      expect((await limitsOf(o)).limits.members).toBe(7);
    });

    it('an expired override stops applying; one tenant’s override leaves another alone', async () => {
      const [a, b] = [await owner(), await owner()];
      const expiresAt = new Date(t.clock.now().getTime() + 10 * 60_000).toISOString();
      const res = await setLimits(a.workspaceId, {
        limits: { messenger: 4, instagram: 0 },
        expiresAt,
        reason: 'Trial of more Pages',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((await limitsOf(a)).limits).toMatchObject({ messenger: 4, instagram: 0 });
      expect((await limitsOf(b)).limits).toMatchObject({ messenger: 2, instagram: 2 });

      t.clock.advance(11 * 60_000);
      expect((await limitsOf(a)).limits).toMatchObject({ messenger: 2, instagram: 2 });
    });

    it('the tenant detail shows plan, override and effective values; every change is audited', async () => {
      const o = await owner();
      const changed = await setLimits(o.workspaceId, {
        limits: { members: 8 },
        reason: 'Larger pilot team',
      });
      const members = changed
        .json<{ limits: { key: string }[] }>()
        .limits.find((l) => l.key === 'members');
      expect(members).toEqual({
        key: 'members',
        plan: 5,
        override: { value: 8, reason: 'Larger pilot team', expiresAt: null },
        effective: 8,
      });
      const [entry] = await adminQuery<{
        action: string;
        before: object;
        after: object;
        reason: string;
      }>(
        t.db.adminUrl,
        `SELECT action, before, after, reason FROM platform_audit_logs
         WHERE tenant_id = $1 AND action = 'tenant.change_limits'`,
        [o.workspaceId],
      );
      expect(entry).toMatchObject({
        action: 'tenant.change_limits',
        reason: 'Larger pilot team',
        before: { members: { override: null, effective: 5 } },
        after: { members: { override: 8, effective: 8 } },
      });
    });

    it('refuses a missing reason, a past expiry, an unknown key, and non-super admins', async () => {
      const o = await owner();
      const url = `/admin/tenants/${o.workspaceId}/limits`;
      expect((await asAdmin('POST', url, { limits: { members: 6 } })).statusCode).toBe(422);
      expect((await asAdmin('POST', url, { limits: {}, reason: 'Nothing' })).statusCode).toBe(422);
      expect(
        (await asAdmin('POST', url, { limits: { seats: 6 }, reason: 'Unknown key' })).statusCode,
      ).toBe(422);
      const past = await asAdmin('POST', url, {
        limits: { members: 6 },
        expiresAt: new Date(t.clock.now().getTime() - 1000).toISOString(),
        reason: 'Already over',
      });
      expect(past.statusCode).toBe(422);
      expect(
        (
          await asAdmin('POST', `/admin/tenants/${randomUUID()}/limits`, {
            limits: { members: 6 },
            reason: 'No such tenant',
          })
        ).statusCode,
      ).toBe(404);

      for (const role of ['support', 'finance'] as const) {
        const other = await adminLogin(t, await createTestAdmin(t, role));
        expect(
          (await asAdmin('POST', url, { limits: { members: 6 }, reason: 'Not mine' }, other.token))
            .statusCode,
        ).toBe(403);
        expect((await asAdmin('GET', '/admin/signup', undefined, other.token)).statusCode).toBe(
          403,
        );
        expect(
          (
            await asAdmin(
              'POST',
              '/admin/invite-codes',
              { label: 'x', maxUses: 1, reason: 'Not mine' },
              other.token,
            )
          ).statusCode,
        ).toBe(403);
      }
    });
  });

  describe('signup mode and invite codes', () => {
    it('the sandbox opens signup only while no admin has chosen a mode', async () => {
      const db = createDatabase(t.db.appUrl, { max: 1 });
      try {
        await adminQuery(
          t.db.adminUrl,
          `UPDATE system_settings SET value = '"invite_code"', updated_by = NULL WHERE key = 'signup_mode'`,
        );
        expect(await openSandboxSignup(db)).toBe('opened');
        expect((await call('GET', '/v1/auth/signup-config', null)).json()).toEqual({
          mode: 'open',
        });
        expect((await setMode('invite_code')).statusCode).toBe(200);
        expect(await openSandboxSignup(db)).toBe('kept');
        expect((await call('GET', '/v1/auth/signup-config', null)).json()).toEqual({
          mode: 'invite_code',
        });
      } finally {
        await db.close();
        await setMode('open');
      }
    });

    const createCode = async (body: object = {}) => {
      const res = await asAdmin('POST', '/admin/invite-codes', {
        label: 'Kesari Threads, Surat',
        maxUses: 1,
        reason: 'Pilot invitation',
        ...body,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<{ code: string; inviteCode: { id: string; hint: string; state: string } }>();
    };
    const usedCount = async (id: string) =>
      (
        await adminQuery<{ used_count: number }>(
          t.db.adminUrl,
          `SELECT used_count FROM invite_codes WHERE id = $1`,
          [id],
        )
      )[0]!.used_count;

    it('AC: in invite_code mode, signup without a usable code is refused with a clear message', async () => {
      const mode = await setMode('invite_code');
      expect(mode.statusCode).toBe(200);
      expect(mode.json()).toMatchObject({ mode: 'invite_code' });
      expect((await call('GET', '/v1/auth/signup-config', null)).json()).toEqual({
        mode: 'invite_code',
      });

      const none = await signup(`${randomUUID()}@example.com`);
      expect(none.statusCode).toBe(403);
      expect(none.json().error).toEqual(
        expect.objectContaining({
          code: 'INVITE_CODE_REQUIRED',
          message:
            'Signup is by invitation during the private beta. Enter the invite code you were given.',
        }),
      );
      const wrong = await signup(`${randomUUID()}@example.com`, 'ABCD-EFGH-JKMN');
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json().error.message).toContain('That invite code is not valid');

      const revoked = await createCode();
      expect(
        (
          await asAdmin('POST', `/admin/invite-codes/${revoked.inviteCode.id}/revoke`, {
            reason: 'Sent to the wrong person',
          })
        ).statusCode,
      ).toBe(200);
      expect((await signup(`${randomUUID()}@example.com`, revoked.code)).statusCode).toBe(403);
      expect(
        (
          await asAdmin('POST', `/admin/invite-codes/${revoked.inviteCode.id}/revoke`, {
            reason: 'Again',
          })
        ).statusCode,
      ).toBe(409);

      const expiring = await createCode({
        expiresAt: new Date(t.clock.now().getTime() + 3600_000).toISOString(),
      });
      t.clock.advance(3601_000);
      expect((await signup(`${randomUUID()}@example.com`, expiring.code)).statusCode).toBe(403);
    });

    it('a valid code signs up once (case and dashes ignored); a used-up code is refused', async () => {
      await setMode('invite_code');
      const { code, inviteCode } = await createCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(inviteCode.hint).toBe(code.slice(-4));

      const email = `${randomUUID()}@example.com`;
      const ok = await signup(email, code.replace(/-/g, '').toLowerCase());
      expect(ok.statusCode, ok.body).toBe(202);
      expect(await usedCount(inviteCode.id)).toBe(1);
      expect(t.outbox.tokenFor(email)).toBeTruthy();

      expect((await signup(`${randomUUID()}@example.com`, code)).statusCode).toBe(403);
      const list = await asAdmin('GET', '/admin/invite-codes');
      expect(
        list
          .json<{ items: { id: string; state: string }[] }>()
          .items.find((i) => i.id === inviteCode.id)?.state,
      ).toBe('used_up');
    });

    it('two parallel signups for the last use: exactly one gets an account', async () => {
      await setMode('invite_code');
      const { code, inviteCode } = await createCode();
      const results = await Promise.all([
        signup(`${randomUUID()}@example.com`, code),
        signup(`${randomUUID()}@example.com`, code),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([202, 403]);
      expect(await usedCount(inviteCode.id)).toBe(1);
    });

    it('an existing email does not use the code; accepting an invitation needs no code', async () => {
      await setMode('open');
      const o = await owner();
      await setMode('invite_code');
      const { code, inviteCode } = await createCode();
      expect((await signup(o.email, code)).statusCode).toBe(202);
      expect(await usedCount(inviteCode.id)).toBe(0);

      const email = `${randomUUID()}@example.com`;
      expect((await invite(o, email)).statusCode).toBe(201);
      expect((await acceptNew(email)).statusCode).toBe(200);
    });

    it('in open mode no code is needed; every change is audited and the code never is', async () => {
      await setMode('open');
      expect((await call('GET', '/v1/auth/signup-config', null)).json()).toEqual({ mode: 'open' });
      expect((await signup(`${randomUUID()}@example.com`)).statusCode).toBe(202);

      const { code, inviteCode } = await createCode({ label: 'Audit check' });
      const entries = await adminQuery<{ action: string; reason: string; text: string }>(
        t.db.adminUrl,
        `SELECT action, reason, concat_ws(' ', before::text, after::text) AS text
         FROM platform_audit_logs WHERE action IN ('settings.change', 'invite_code.create', 'invite_code.revoke')`,
      );
      expect(entries.map((e) => e.action)).toEqual(
        expect.arrayContaining(['settings.change', 'invite_code.create', 'invite_code.revoke']),
      );
      expect(entries.every((e) => e.reason.length >= 3)).toBe(true);
      for (const e of entries) {
        expect(e.text ?? '').not.toContain(code);
        expect(e.text ?? '').not.toContain(code.replace(/-/g, ''));
      }
      const created = entries.find(
        (e) => e.action === 'invite_code.create' && e.text?.includes(inviteCode.hint),
      );
      expect(created).toBeTruthy();
      expect((await asAdmin('PUT', '/admin/signup', { mode: 'open' })).statusCode).toBe(422);
    });
  });
});
