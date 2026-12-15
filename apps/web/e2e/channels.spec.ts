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
  connectedAt: '2026-12-15T09:00:00.000Z',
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
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `${state.name} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
        }
      }
    });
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
