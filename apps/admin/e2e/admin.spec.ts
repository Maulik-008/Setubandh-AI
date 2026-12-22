import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import {
  adminSession,
  AUDIT_ENTRY,
  CHANNEL_HEALTH,
  EVENT_ID,
  TENANT_ID,
  TENANT_ROWS,
  tenantDetail,
  WEBHOOK,
} from '../src/test/fixtures';

/** M1-33: every page runs under the shipped Content-Security-Policy; a violation fails the test. */
const test = base.extend({
  context: async ({ context }, use) => {
    const violations: string[] = [];
    await context.exposeBinding('__reportCspViolation', (_source, violation: string) => {
      violations.push(violation);
    });
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        // WebKit reports the <style> Playwright injects to freeze animations for screenshots, with
        // no source file. Styles the app's code or HTML adds always carry their URL.
        if (event.effectiveDirective === 'style-src-elem' && !event.sourceFile) return;
        const report = (window as unknown as { __reportCspViolation: (v: string) => void })
          .__reportCspViolation;
        report(
          `${event.effectiveDirective} blocked ${event.blockedURI || 'inline'} at ${event.sourceFile}:${event.lineNumber}`,
        );
      });
    });
    await use(context);
    expect(violations, 'Content-Security-Policy violations').toEqual([]);
  },
});

// M1-30: every admin screen is axe clean (WCAG 2.2 AA, serious and critical) in both colour
// modes at 375 and 1280 px, with no sideways scrolling. The API is mocked.

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function mockAdminApi(page: Page, signedIn: boolean) {
  await page.route('**/admin/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    // Page navigations and assets are the app's, not the API's.
    if (route.request().resourceType() === 'document' || !path.startsWith('/admin/')) {
      return route.fallback();
    }
    if (path === '/admin/auth/refresh') {
      return route.fulfill(
        signedIn
          ? json(adminSession())
          : json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in.', requestId: 'r' } }, 401),
      );
    }
    if (path === '/admin/tenants')
      return route.fulfill(json({ items: TENANT_ROWS, nextCursor: null }));
    if (path === `/admin/tenants/${TENANT_ID}`) {
      return route.fulfill(json(tenantDetail({ internalNote: 'Pilot customer' })));
    }
    if (path === '/admin/webhook-events') {
      const { payload: _payload, ...row } = WEBHOOK;
      return route.fulfill(json({ items: [row], nextCursor: null }));
    }
    if (path === `/admin/webhook-events/${EVENT_ID}`) return route.fulfill(json(WEBHOOK));
    if (path === '/admin/channels/health') return route.fulfill(json(CHANNEL_HEALTH));
    if (path === '/admin/signup')
      return route.fulfill(json({ mode: 'invite_code', updatedAt: null }));
    if (path === '/admin/invite-codes') {
      return route.fulfill(
        json({
          items: [
            {
              id: '01936f9e-0000-7000-8000-0000000000c1',
              hint: 'WXYZ',
              label: 'Kesari pilot',
              maxUses: 3,
              usedCount: 1,
              expiresAt: '2027-01-31T18:29:59.999Z',
              revokedAt: null,
              state: 'active',
              createdAt: '2026-12-18T12:00:00.000Z',
            },
          ],
          nextCursor: null,
        }),
      );
    }
    if (path === '/admin/audit-logs') {
      return route.fulfill(json({ items: [AUDIT_ENTRY], nextCursor: null }));
    }
    return route.fulfill(
      json({ error: { code: 'NOT_FOUND', message: 'No.', requestId: 'r' } }, 404),
    );
  });
}

async function expectAccessible(page: Page) {
  // A dialog fades in; measure contrast once every animation has finished.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running'),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    blocking.map(
      (v) => `${v.impact}: ${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(' | ')})`,
    ),
    'serious or critical accessibility violations',
  ).toEqual([]);
}

const SCREENS = [
  { path: '/tenants', heading: 'Tenants' },
  { path: `/tenants/${TENANT_ID}`, heading: 'Kesari Threads' },
  { path: `/tenants/${TENANT_ID}/members`, heading: 'Kesari Threads' },
  { path: `/tenants/${TENANT_ID}/channels`, heading: 'Kesari Threads' },
  { path: `/tenants/${TENANT_ID}/activity`, heading: 'Kesari Threads' },
  { path: '/webhooks', heading: 'Webhooks' },
  { path: `/webhooks/${EVENT_ID}`, heading: 'Webhook event' },
  { path: '/channels', heading: 'Channel health' },
  { path: '/audit', heading: 'Audit log' },
  { path: '/signup', heading: 'Signup' },
] as const;

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`admin in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test('AC: sign-in and every admin screen are axe clean at 375 and 1280', async ({ page }) => {
      test.setTimeout(120_000);
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await mockAdminApi(page, false);
        await page.goto('/login');
        await expect(page.getByRole('heading', { name: 'Admin sign-in' })).toBeVisible();
        await expectAccessible(page);

        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await mockAdminApi(page, true);
        for (const screen of SCREENS) {
          await page.goto(screen.path);
          await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
          await page.waitForLoadState('networkidle');
          await expectAccessible(page);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `${screen.path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
        }
      }
    });

    test('M1-31: the limits and invite code dialogs are axe clean', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await mockAdminApi(page, true);
      await page.goto(`/tenants/${TENANT_ID}`);
      await page.getByRole('button', { name: 'Edit limits' }).click();
      await expect(page.getByRole('dialog', { name: 'Edit limits' })).toBeVisible();
      await expectAccessible(page);

      await page.goto('/signup');
      await page.getByRole('button', { name: 'Create code' }).click();
      await expect(page.getByRole('dialog', { name: 'Create invite code' })).toBeVisible();
      await expectAccessible(page);
    });
  });
}
