import { COLOR_SCHEMES, expect, mockSignedInApi, test } from './fixtures';

/**
 * M1-13 acceptance on the signed-in app (mocked API):
 * - every screen and settings tab has a URL that deep-links, and browser back works;
 * - axe clean in both colour modes at 375 and 1280 (the sweep runs once, Chromium desktop);
 * - screenshot baselines of key screens (CI-owned, see docs/testing.md).
 */
const APP_SCREENS = [
  { path: '/', heading: 'Home', level: 1 },
  { path: '/inbox', heading: 'Inbox', level: 1 },
  { path: '/inbox/01900000-0000-7000-8000-00000000c000', heading: 'Meera Iyer', level: 2 },
  { path: '/settings/workspace', heading: 'Workspace profile', level: 2 },
  { path: '/settings/members', heading: 'Members', level: 2 },
  { path: '/settings/channels', heading: 'Channels', level: 2 },
  { path: '/settings/saved-replies', heading: 'Saved replies', level: 2 },
  { path: '/settings/profile', heading: 'Your profile', level: 2 },
] as const;

for (const colorScheme of COLOR_SCHEMES) {
  test.describe(`signed-in app in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test('AC: every app screen is axe clean at 375 and 1280, without sideways scrolling', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'viewport sweep runs once');
      // 8 screens at 2 widths, each loaded and scanned: more than the default 30 s on CI runners.
      test.setTimeout(120_000);
      await mockSignedInApi(page);
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        for (const screen of APP_SCREENS) {
          await page.goto(screen.path);
          await expect(
            page.getByRole('heading', { level: screen.level, name: screen.heading }).first(),
          ).toBeVisible();
          await page.waitForLoadState('networkidle');
          await expectAccessible();
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `${screen.path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
        }
      }
    });

    test('AC: the composer in Note mode, with the @mention menu open, is axe clean (M1-21)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/inbox/01900000-0000-7000-8000-00000000c000');
      await expect(page.getByRole('article', { name: 'Note by Ravi Kumar' })).toBeVisible();
      await page.getByRole('radio', { name: 'Note' }).click();
      const box = page.getByRole('combobox', { name: 'Private note for your team' });
      await box.click();
      await box.pressSequentially('@');
      await expect(page.getByRole('option').first()).toBeVisible();
      await expectAccessible();
    });

    test('AC: the "/" saved-reply picker and the saved-reply dialog are axe clean (M1-21)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      // The chips need a composer at least 36rem wide: at 1440 the thread pane is about 640 px.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/inbox/01900000-0000-7000-8000-00000000c000');
      const box = page.getByRole('combobox', { name: 'Reply to Meera Iyer' });
      await expect(page.getByRole('group', { name: 'Saved replies' })).toBeVisible();
      await box.click();
      await box.pressSequentially('/th');
      await expect(page.getByRole('option', { name: /\/thanks/ })).toBeVisible();
      await expectAccessible();

      await page.goto('/settings/saved-replies');
      await page.getByRole('button', { name: 'New saved reply' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForTimeout(400); // the dialog's fade-in, so colours are final
      await expectAccessible();
    });

    test('AC: the closed-window template composer is axe clean (M1-22)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      const closedId = '01900000-0000-7000-8000-00000000c009';
      await page.route(`**/v1/conversations/${closedId}`, (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            id: closedId,
            status: 'open',
            channel: {
              id: '01900000-0000-7000-8000-0000000000e1',
              type: 'whatsapp',
              name: 'Kesari Threads',
            },
            contact: {
              id: '01900000-0000-7000-8000-00000000d009',
              name: 'Kavya Rao',
              phone: '+919812300000',
            },
            assignee: null,
            lastMessagePreview: 'I will order later',
            lastActivityAt: new Date(Date.now() - 27 * 3_600_000).toISOString(),
            unreadCount: 0,
            windowExpiresAt: new Date(Date.now() - 3.2 * 3_600_000).toISOString(),
          }),
        }),
      );
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/inbox/${closedId}`);
      await expect(page.getByText('Window closed 3 h ago').first()).toBeVisible();
      await page.getByRole('combobox', { name: 'Template' }).click();
      await page.getByRole('option', { name: /order_update/ }).click();
      await page.getByRole('textbox', { name: /^Value 1/ }).fill('Kavya');
      await expect(page.getByTestId('template-preview')).toHaveText(
        'Hi Kavya, your order {{2}} is on its way.',
      );
      await expectAccessible();
    });

    test('AC: the thread header with the assign menu open is axe clean (M1-23)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/inbox/01900000-0000-7000-8000-00000000c000');
      const assignee = page.getByRole('button', { name: /^Assignee: / });
      await expect(assignee).toBeVisible();
      await expect(page.getByRole('button', { name: 'Resolve' })).toBeVisible();
      await assignee.click();
      await expect(page.getByRole('menuitem', { name: /Assign to me/ })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Ravi Kumar/ })).toBeVisible();
      await expectAccessible();
    });

    test('AC: the contact panel is axe clean as the 2xl rail and as the drawer (M1-27)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto('/inbox/01900000-0000-7000-8000-00000000c000');
      const rail = page.getByRole('complementary', { name: 'Contact details' });
      await expect(rail.getByText('@meera.styles')).toBeVisible();
      await rail.getByRole('button', { name: 'Edit name' }).click();
      await expect(rail.getByRole('textbox', { name: 'Name' })).toBeFocused();
      await expectAccessible();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: 'Contact details' }).click();
      const drawer = page.getByRole('dialog', { name: 'Contact details' });
      await expect(drawer.getByText('Loved the lehenga')).toBeVisible();
      await expectAccessible();
    });

    test('AC: Home with its checklist, numbers, waiting list and channel health is axe clean (M1-28)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      await mockSignedInApi(page, {
        channels: [
          {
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
            lastWebhookAt: null,
            tokenExpiresAt: null,
            checkedAt: null,
          },
        ],
        home: {
          metrics: {
            openCount: 12,
            unassignedCount: 4,
            newToday: 3,
            medianFirstReplySeconds: 4800,
            firstReplySample: 9,
            computedAt: '2026-12-20T08:35:00.000Z',
          },
          waiting: {
            total: 3,
            items: [
              ['c1', 'Meera Iyer', 'whatsapp', 75],
              ['c2', 'Arjun Mehta', 'instagram', 20],
              ['c3', 'Riya Shah', 'messenger', 5],
            ].map(([n, name, type, minutes]) => ({
              conversationId: `01900000-0000-7000-8000-000000000${n}0`,
              contactName: name,
              channelType: type,
              preview: 'Is the silk dupatta in stock?',
              waitingSince: ago(minutes as number),
              windowExpiresAt: ago((minutes as number) - 24 * 60),
            })),
          },
          checklist: {
            emailVerified: false,
            whatsappConnected: true,
            metaConnected: false,
            teammateInvited: false,
            firstReplySent: true,
          },
        },
      });
      for (const width of [375, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        await expect(page.getByText('1 h 20 min')).toBeVisible();
        await expect(page.getByRole('heading', { level: 3, name: 'Kesari Threads' })).toBeVisible();
        await expectAccessible();
      }
    });

    test('AC: the notification centre and the notification settings are axe clean (M1-29)', async ({
      page,
      expectAccessible,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium-desktop', 'runs once');
      await mockSignedInApi(page);
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        await page.getByRole('button', { name: 'Notifications, 2 unread' }).click();
        const centre = page.getByRole('dialog');
        await expect(centre.getByText('Rohan Gupta assigned you Meera Iyer')).toBeVisible();
        await expect(centre.getByRole('button', { name: 'Mark all as read' })).toBeVisible();
        await expectAccessible();
        await page.keyboard.press('Escape');

        await page.goto('/settings/profile');
        await expect(page.getByRole('group', { name: /^Mentions/ })).toBeVisible();
        await expect(
          page.getByText('Browser push is not set up on this server yet.'),
        ).toBeVisible();
        await expectAccessible();
      }
    });

    test('key screens match their baselines', async ({ page }) => {
      // Home greets by the time of day and shows the date: the picture must not depend on either.
      await page.clock.setFixedTime(new Date('2026-11-24T10:00:00Z'));
      await mockSignedInApi(page);
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      await expect(page.getByText('Tuesday, November 24')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect(page).toHaveScreenshot(`home-${colorScheme}.png`, { fullPage: true });
      await page.goto('/settings/members');
      await expect(page.getByText('Ravi Kumar').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveScreenshot(`members-${colorScheme}.png`, { fullPage: true });
    });
  });
}

test('AC: every screen has a URL; navigation and browser back work', async ({ page }) => {
  await mockSignedInApi(page);
  // Deep links.
  for (const screen of APP_SCREENS) {
    await page.goto(screen.path);
    await expect(
      page.getByRole('heading', { level: screen.level, name: screen.heading }).first(),
    ).toBeVisible();
  }
  // Navigate through the app, then walk back through history.
  await page.goto('/');
  const nav = page.getByRole('link', { name: 'Inbox' }).filter({ visible: true }).first();
  await nav.click();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.getByRole('link', { name: 'Settings' }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/workspace$/);
  await page.getByRole('link', { name: 'Members' }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/members$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Members' })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/workspace$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Workspace profile' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
});

test('a reload keeps the user signed in (silent refresh through the cookie)', async ({ page }) => {
  await mockSignedInApi(page);
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { level: 2, name: 'Your profile' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: 'Your profile' })).toBeVisible();
});
