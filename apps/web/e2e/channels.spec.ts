import { COLOR_SCHEMES, expect, mockSignedInApi, test } from './fixtures';

/**
 * M1-16: Settings › Channels states are axe clean in both colour modes at 375 and 1280
 * (mocked API, stubbed Facebook SDK). The connect flow itself is covered by the browser tests.
 */
const CONNECTED = {
  id: '01900000-0000-7000-8000-0000000000e1',
  type: 'whatsapp',
  name: 'Kesari Threads',
  status: 'connected',
  displayNumber: '+91 98123 45678',
  verifiedName: 'Kesari Threads',
  quality: 'GREEN',
  tier: 'TIER_1K',
  username: null,
  connectedAt: '2026-12-15T09:00:00.000Z',
  statusReason: null,
  lastWebhookAt: '2026-12-20T09:30:00.000Z',
  tokenExpiresAt: null,
  checkedAt: '2026-12-20T03:17:00.000Z',
};

/** M1-26: one channel per health state. */
const HEALTH_CHANNELS = [
  {
    ...CONNECTED,
    status: 'needs_attention',
    statusReason: 'token_invalid',
    tokenExpiresAt: '2027-02-18T00:00:00.000Z',
  },
  {
    ...CONNECTED,
    id: '01900000-0000-7000-8000-0000000003e1',
    type: 'messenger',
    name: 'Kesari Boutique',
    status: 'needs_attention',
    statusReason: 'permission_missing',
    displayNumber: null,
    verifiedName: null,
    quality: null,
    tier: null,
  },
  {
    ...CONNECTED,
    id: '01900000-0000-7000-8000-0000000004e1',
    type: 'instagram',
    name: '@kesari.boutique',
    status: 'disconnected',
    displayNumber: null,
    verifiedName: null,
    quality: null,
    tier: null,
    username: 'kesari.boutique',
    lastWebhookAt: null,
  },
];

/** M1-24: a Page and its Instagram account. */
const META_CHANNELS = [
  {
    ...CONNECTED,
    id: '01900000-0000-7000-8000-0000000001e1',
    type: 'messenger',
    name: 'Kesari Boutique',
    displayNumber: null,
    verifiedName: null,
    quality: null,
    tier: null,
  },
  {
    ...CONNECTED,
    id: '01900000-0000-7000-8000-0000000002e1',
    type: 'instagram',
    name: '@kesari.boutique',
    displayNumber: null,
    verifiedName: null,
    quality: null,
    tier: null,
    username: 'kesari.boutique',
  },
];

const PICKER = {
  sessionId: 'sess_abcdefghijklmnopqrstuv',
  pages: [
    {
      pageId: '108000000000001',
      name: 'Kesari Boutique',
      state: 'available',
      instagram: { accountId: '178000000000001', username: 'kesari.boutique', state: 'available' },
    },
    {
      pageId: '108000000000002',
      name: 'Kesari Cafe',
      state: 'connected_elsewhere',
      instagram: null,
    },
  ],
};

const STATES: {
  name: string;
  options: { emailVerified?: boolean; channels?: object[] };
  expectText: string;
}[] = [
  { name: 'empty, ready to connect', options: {}, expectText: 'Before you connect' },
  {
    name: 'unverified email',
    options: { emailVerified: false },
    expectText: 'Confirm your email first',
  },
  {
    name: 'connected number with the payment reminder',
    options: { channels: [CONNECTED] },
    expectText: 'Add a payment method in WhatsApp Manager.',
  },
  {
    name: 'connected Page and Instagram account (M1-24)',
    options: { channels: META_CHANNELS },
    expectText: 'Facebook Messenger',
  },
  {
    name: 'needs attention and disconnected, with fix steps (M1-26)',
    options: { channels: HEALTH_CHANNELS },
    expectText: 'A permission was removed',
  },
];

for (const colorScheme of COLOR_SCHEMES) {
  test.describe(`Settings › Channels in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test('every state is axe clean at 375 and 1280, without sideways scrolling', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'viewport sweep runs once');
      for (const state of STATES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await mockSignedInApi(page, state.options);
        for (const width of [375, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto('/settings/channels');
          await expect(page.getByText(state.expectText).first()).toBeVisible();
          await page.waitForLoadState('networkidle');
          await expectAccessible();
          // Redesign phase 7: the health behind Details is measured too.
          const details = page.getByRole('main').getByRole('button', { name: /^Details for / });
          for (const toggle of await details.all()) await toggle.click();
          if ((await details.count()) > 0) {
            await expect(page.getByText('Last message received').first()).toBeVisible();
            await expect(page.locator('[data-busy]')).toHaveCount(0);
            await expectAccessible();
          }
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `${state.name} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
        }
      }
    });
  });
}

for (const colorScheme of COLOR_SCHEMES) {
  test(`AC: the Page picker is axe clean in ${colorScheme} mode (M1-24)`, async ({
    page,
    expectAccessible,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once per mode');
    await page.emulateMedia({ colorScheme });
    await mockSignedInApi(page);
    // Facebook Login answers with a code; the API answers with the Pages.
    await page.route('https://connect.facebook.net/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: "window.FB = { init() {}, login(cb) { cb({ authResponse: { code: 'e2e-code' } }); } }; window.fbAsyncInit && window.fbAsyncInit();",
      }),
    );
    await page.route('**/v1/channels/facebook/pages', (route) =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(PICKER) }),
    );
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings/channels');
      const button = page.getByRole('button', { name: 'Connect Facebook and Instagram' }).first();
      await expect(button).not.toHaveAttribute('aria-disabled', 'true');
      await button.click();
      const dialog = page.getByRole('dialog', { name: 'Choose what to connect' });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByText('No Instagram professional account is linked to this Page'),
      ).toBeVisible();
      // Measure contrast once the dialog has finished fading in, not mid-animation.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)),
      );
      await expectAccessible();
    }
  });
}

test('cancelling the Facebook window leaves nothing behind and says so', async ({ page }) => {
  await mockSignedInApi(page);
  let connectCalls = 0;
  await page.route('**/v1/channels/whatsapp/embedded-signup', (route) => {
    connectCalls++;
    return route.fulfill({ status: 500 });
  });
  await page.goto('/settings/channels');
  const button = page.getByRole('button', { name: 'Connect WhatsApp' }).first();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  await button.click();
  await expect(page.getByText('Connection cancelled. Nothing was changed.').first()).toBeVisible();
  expect(connectCalls).toBe(0);
});
