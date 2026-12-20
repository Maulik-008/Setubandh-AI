import { randomUUID } from 'node:crypto';
import { createDatabase } from '@setubandh/db';
import type { AdminRole } from '@setubandh/shared';
import { testEnv } from '@setubandh/testing';
import { adminTotp, createPlatformAdmin } from '../../src/modules/platform-admin';
import type { AuthTestApp } from './auth-app';

export const ADMIN_PASSWORD = 'admin correct horse staple';

export interface TestAdmin {
  id: string;
  email: string;
  secret: string;
  /** The current code at the app's (fake) clock. */
  code: () => string;
}

/** A platform admin with TOTP, created the way `pnpm admin:create` does it. */
export async function createTestAdmin(
  t: AuthTestApp,
  role: AdminRole = 'super_admin',
  /** The app's ENCRYPTION_KEY when a suite overrides it. */
  encryptionKey = testEnv().ENCRYPTION_KEY!,
) {
  const db = createDatabase(t.db.appUrl, { max: 1 });
  const email = `ops-${randomUUID()}@example.com`;
  try {
    const created = await createPlatformAdmin(
      db,
      {
        encryptionKey,
        breached: { isBreached: (p) => Promise.resolve(t.breached.has(p)) },
      },
      { email, name: `Ops ${role}`, password: ADMIN_PASSWORD, role },
    );
    const admin: TestAdmin = {
      id: created.id,
      email,
      secret: created.totpSecret,
      code: () =>
        adminTotp(created.totpSecret, email).generate({ timestamp: t.clock.now().getTime() }),
    };
    return admin;
  } finally {
    await db.close();
  }
}

/** Pull the admin refresh cookie value out of a Set-Cookie header. */
export function adminRefreshCookie(setCookie: string | string[] | undefined): string {
  const header = (Array.isArray(setCookie) ? setCookie : [setCookie ?? '']).find((c) =>
    c.startsWith('sb_admin_refresh='),
  );
  const value = header?.split(';')[0]?.split('=')[1];
  if (!value) throw new Error('No sb_admin_refresh cookie was set');
  return value;
}

/** Sign in as an admin. Moves the clock one TOTP step first, since a code works only once. */
export async function adminLogin(t: AuthTestApp, admin: TestAdmin) {
  t.clock.advance(31_000);
  const res = await t.app.inject({
    method: 'POST',
    url: '/admin/auth/login',
    payload: { email: admin.email, password: ADMIN_PASSWORD, code: admin.code() },
    headers: { 'x-forwarded-for': `10.91.${Math.floor(Math.random() * 250)}.1` },
  });
  if (res.statusCode !== 200) throw new Error(`admin login failed: ${res.statusCode} ${res.body}`);
  return {
    token: res.json<{ accessToken: string }>().accessToken,
    cookie: adminRefreshCookie(res.headers['set-cookie']),
  };
}
