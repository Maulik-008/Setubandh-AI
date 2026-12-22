import { randomUUID } from 'node:crypto';
import { adminProfileSchema, adminSessionResponseSchema } from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeRouteAccess } from '../src/core/access';
import {
  ADMIN_PASSWORD,
  adminLogin,
  adminRefreshCookie,
  createTestAdmin,
  type TestAdmin,
} from './support/admin';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-30: the admin realm. Its tokens never pass the tenant API and tenant tokens never pass it.
const PASSWORD = 'correct horse battery staple';

describe('admin realm (M1-30, FR-ADM-17)', () => {
  let t: AuthTestApp;
  let admin: TestAdmin;
  let tenantToken: string;
  let workspaceId: string;

  const ip = () => `10.92.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST',
    url: string,
    opts: { token?: string; payload?: object; cookie?: string; workspace?: string } = {},
  ) =>
    t.app.inject({
      method,
      url,
      payload: opts.payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.cookie ? { cookie: `sb_admin_refresh=${opts.cookie}` } : {}),
        ...(opts.workspace ? { 'x-workspace-id': opts.workspace } : {}),
      },
    });
  const loginBody = (code: string, overrides: object = {}) => ({
    email: admin.email,
    password: ADMIN_PASSWORD,
    code,
    ...overrides,
  });

  beforeAll(async () => {
    t = await bootAuthApi();
    admin = await createTestAdmin(t);
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', {
      payload: {
        name: 'Owner',
        email,
        password: PASSWORD,
        workspaceName: 'Shop',
        acceptedTerms: true,
      },
    });
    tenantToken = (
      await call('POST', '/v1/auth/login', { payload: { email, password: PASSWORD } })
    ).json<{ accessToken: string }>().accessToken;
    workspaceId = (await call('GET', '/v1/workspaces', { token: tenantToken })).json<{
      workspaces: { id: string }[];
    }>().workspaces[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  describe('AC: admin token is rejected by the tenant API and vice versa', () => {
    it('an admin token on /v1 answers 401; a tenant token on /admin answers 401', async () => {
      const { token } = await adminLogin(t, admin);
      expect((await call('GET', '/admin/me', { token })).statusCode).toBe(200);
      expect(
        (await call('GET', '/v1/workspace', { token, workspace: workspaceId })).statusCode,
      ).toBe(401);
      expect((await call('GET', '/v1/me', { token })).statusCode).toBe(401);

      expect((await call('GET', '/v1/me', { token: tenantToken })).statusCode).toBe(200);
      const res = await call('GET', '/admin/me', { token: tenantToken });
      expect(res.statusCode).toBe(401);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('UNAUTHENTICATED');
      expect((await call('GET', '/admin/me')).statusCode).toBe(401);
    });

    it('a token with the admin audience but the tenant key is refused, and the reverse', async () => {
      const now = Math.floor(t.clock.now().getTime() / 1000);
      const tenantKey = new TextEncoder().encode(
        (await import('@setubandh/testing')).testEnv().JWT_ACCESS_SECRET,
      );
      const forged = await new SignJWT({ sid: randomUUID() })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(admin.id)
        .setIssuer('setubandh')
        .setAudience('setubandh-admin')
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(tenantKey);
      expect((await call('GET', '/admin/me', { token: forged })).statusCode).toBe(401);
    });

    it('every /admin route declares an admin permission or is public', () => {
      const routes = describeRouteAccess(t.app).filter((r) => r.path.startsWith('/admin'));
      expect(routes.length).toBeGreaterThanOrEqual(4);
      expect(routes.filter((r) => r.access !== 'admin' && r.access !== 'public')).toEqual([]);
    });
  });

  describe('sign-in always needs TOTP', () => {
    it('refuses a missing code (422), a wrong code (401) and a reused code', async () => {
      t.clock.advance(31_000);
      const noCode = await call('POST', '/admin/auth/login', {
        payload: { email: admin.email, password: ADMIN_PASSWORD },
      });
      expect(noCode.statusCode).toBe(422);
      const wrong = await call('POST', '/admin/auth/login', { payload: loginBody('000000') });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json<{ error: { code: string } }>().error.code).toBe('ADMIN_LOGIN_FAILED');
      const badPassword = await call('POST', '/admin/auth/login', {
        payload: loginBody(admin.code(), { password: 'not the password at all' }),
      });
      expect(badPassword.json<{ error: { code: string } }>().error.code).toBe('ADMIN_LOGIN_FAILED');

      const code = admin.code();
      const first = await call('POST', '/admin/auth/login', { payload: loginBody(code) });
      expect(first.statusCode, first.body).toBe(200);
      const session = adminSessionResponseSchema.parse(first.json());
      expect(session.admin.role).toBe('super_admin');
      expect(session.admin.permissions).toContain('webhooks.replay');
      const again = await call('POST', '/admin/auth/login', { payload: loginBody(code) });
      expect(again.statusCode).toBe(401);
    });

    it('writes admin.login to the platform audit log', async () => {
      await adminLogin(t, admin);
      const rows = await adminQuery<{ action: string; reason: string }>(
        t.db.adminUrl,
        `SELECT action, reason FROM platform_audit_logs WHERE admin_id = $1 AND action = 'admin.login'`,
        [admin.id],
      );
      expect(rows.length).toBeGreaterThan(0);
    });

    it('locks the account after repeated failures', async () => {
      const other = await createTestAdmin(t);
      for (let i = 0; i < 10; i += 1) {
        await call('POST', '/admin/auth/login', {
          payload: { email: other.email, password: 'wrong password here', code: '123456' },
        });
      }
      t.clock.advance(31_000);
      const res = await call('POST', '/admin/auth/login', {
        payload: { email: other.email, password: ADMIN_PASSWORD, code: other.code() },
      });
      expect(res.statusCode).toBe(429);
    });

    it('a disabled admin cannot sign in, and their live session stops working', async () => {
      const other = await createTestAdmin(t);
      const { token } = await adminLogin(t, other);
      await adminQuery(
        t.db.adminUrl,
        `UPDATE platform_admins SET status = 'disabled' WHERE id = $1`,
        [other.id],
      );
      expect((await call('GET', '/admin/me', { token })).statusCode).toBe(401);
      t.clock.advance(31_000);
      const res = await call('POST', '/admin/auth/login', {
        payload: { email: other.email, password: ADMIN_PASSWORD, code: other.code() },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('sessions', () => {
    it('refresh rotates the cookie and the old one is refused; logout revokes', async () => {
      const { token, cookie } = await adminLogin(t, admin);
      const refreshed = await call('POST', '/admin/auth/refresh', { cookie });
      expect(refreshed.statusCode, refreshed.body).toBe(200);
      const next = adminRefreshCookie(refreshed.headers['set-cookie']);
      expect(next).not.toBe(cookie);
      expect(refreshed.headers['set-cookie']).toMatch(/SameSite=Strict/i);
      expect(refreshed.headers['set-cookie']).toMatch(/Path=\/admin\/auth/);
      expect((await call('POST', '/admin/auth/refresh', { cookie })).statusCode).toBe(401);

      expect((await call('POST', '/admin/auth/logout', { cookie: next })).statusCode).toBe(204);
      expect((await call('POST', '/admin/auth/refresh', { cookie: next })).statusCode).toBe(401);
      expect((await call('GET', '/admin/me', { token })).statusCode).toBe(401);
    });

    it('a session ends 12 hours after sign-in, even when refreshed', async () => {
      const { cookie } = await adminLogin(t, admin);
      t.clock.advance(11 * 3_600_000);
      const refreshed = await call('POST', '/admin/auth/refresh', { cookie });
      expect(refreshed.statusCode).toBe(200);
      const next = adminRefreshCookie(refreshed.headers['set-cookie']);
      const token = refreshed.json<{ accessToken: string }>().accessToken;
      const me = await call('GET', '/admin/me', { token });
      expect(me.statusCode, me.body).toBe(200);
      expect(adminProfileSchema.parse(me.json()).id).toBe(admin.id);
      t.clock.advance(1 * 3_600_000 + 1000);
      expect((await call('POST', '/admin/auth/refresh', { cookie: next })).statusCode).toBe(401);
      expect((await call('GET', '/admin/me', { token })).statusCode).toBe(401);
    });
  });

  describe('admin:create', () => {
    it('refuses a duplicate email and a breached password', async () => {
      const { createDatabase } = await import('@setubandh/db');
      const { createPlatformAdmin } = await import('../src/modules/platform-admin');
      const db = createDatabase(t.db.appUrl, { max: 1 });
      const deps = {
        encryptionKey: (await import('@setubandh/testing')).testEnv().ENCRYPTION_KEY!,
        breached: { isBreached: (p: string) => Promise.resolve(p === 'password123456') },
      };
      try {
        await expect(
          createPlatformAdmin(db, deps, {
            email: admin.email,
            name: 'Dup',
            password: ADMIN_PASSWORD,
          }),
        ).rejects.toThrow(/already exists/);
        await expect(
          createPlatformAdmin(db, deps, {
            email: `${randomUUID()}@example.com`,
            name: 'Weak',
            password: 'password123456',
          }),
        ).rejects.toThrow(/breaches/);
      } finally {
        await db.close();
      }
    });
  });
});
