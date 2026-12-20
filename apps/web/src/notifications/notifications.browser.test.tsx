import { screen, waitFor, within } from '@testing-library/react';
import type { QueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../test/msw';
import {
  apiError,
  findVisibleByRole,
  findVisibleText,
  mockSession,
  mockWorkspaces,
  ownerPreferences,
  renderApp,
  USER,
  WS_A,
} from '../test/render';
import { pushDevice } from './push';
import { notificationSound } from './sound';

// No real service worker next to MSW's, and no audio in CI: both modules expose a replaceable
// object (vi.mock's module server clashes with the MSW worker).
const push = {
  pushState: vi.spyOn(pushDevice, 'state'),
  turnOnPush: vi.spyOn(pushDevice, 'turnOn'),
  turnOffPush: vi.spyOn(pushDevice, 'turnOff'),
};
const sound = { playNotificationSound: vi.spyOn(notificationSound, 'play') };

const CONV = '01900000-0000-7000-8000-00000000c001';
const N1 = '01900000-0000-7000-8000-00000000a001';
const N2 = '01900000-0000-7000-8000-00000000a002';
const N3 = '01900000-0000-7000-8000-00000000a003';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function mockList() {
  const reads: unknown[] = [];
  let unread = 2;
  const items = () => [
    {
      id: N1,
      type: 'assigned',
      data: { conversationId: CONV, actorName: 'Rohan', contactName: 'Priya Shah' },
      readAt: unread >= 2 ? null : minutesAgo(0),
      createdAt: minutesAgo(5),
    },
    {
      id: N2,
      type: 'mention',
      data: { conversationId: CONV, authorName: 'Asha' },
      readAt: unread >= 1 ? null : minutesAgo(0),
      createdAt: minutesAgo(120),
    },
    {
      id: N3,
      type: 'channel_needs_attention',
      data: { channelName: 'Kesari WhatsApp' },
      readAt: minutesAgo(60 * 30),
      createdAt: minutesAgo(60 * 48),
    },
  ];
  worker.use(
    http.get('/v1/notifications', () =>
      HttpResponse.json({ items: items(), unreadCount: unread, nextCursor: null }),
    ),
    http.post('/v1/notifications/read', async ({ request }) => {
      const body = (await request.json()) as { ids?: string[]; all?: boolean };
      reads.push(body);
      unread = body.all ? 0 : Math.max(0, unread - (body.ids?.length ?? 0));
      return HttpResponse.json({ unreadCount: unread });
    }),
    // The thread the notification links to; its content is not under test here.
    http.get(`/v1/conversations/${CONV}`, () => HttpResponse.json({}, { status: 404 })),
  );
  return { reads };
}

/** The first load is done (an event during it is folded into that same request). */
async function settled(queryClient: QueryClient, queryKey: string[]) {
  await waitFor(() => {
    const state = queryClient.getQueryState(queryKey);
    expect(state?.status).toBe('success');
    expect(state?.fetchStatus).toBe('idle');
  });
}

async function openBell(name: RegExp | string) {
  (await findVisibleByRole('button', name)).focus();
  await userEvent.keyboard('{Enter}');
  return within(await screen.findByRole('dialog'));
}

describe('notifications (M1-29, real Chromium, MSW-mocked API)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
    push.pushState.mockReset().mockResolvedValue('off');
    push.turnOnPush.mockReset().mockResolvedValue('on');
    push.turnOffPush.mockReset().mockResolvedValue('off');
    sound.playNotificationSound.mockReset().mockImplementation(() => undefined);
  });

  it('AC1: the bell shows the unread count and lists what happened, newest first, in words', async () => {
    mockSession(true);
    mockWorkspaces();
    mockList();
    renderApp('/');
    const bell = await openBell('Notifications, 2 unread');
    const items = await bell.findAllByRole('button', { name: /assigned|mentioned|needs/i });
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringMatching(/Rohan assigned you Priya Shah.*Unread · 5 minutes ago/),
      expect.stringMatching(/Asha mentioned you in a note.*Unread · 2 hours ago/),
      expect.stringMatching(/Kesari WhatsApp needs attention.*2 days ago/),
    ]);
  });

  it('AC1: opening one marks it read and goes to its conversation', async () => {
    mockSession(true);
    mockWorkspaces();
    const { reads } = mockList();
    const { router } = renderApp('/');
    const bell = await openBell('Notifications, 2 unread');
    await userEvent.click(await bell.findByRole('button', { name: /Rohan assigned/ }));
    await waitFor(() => expect(reads).toEqual([{ ids: [N1] }]));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/inbox/${CONV}`));
    expect(await findVisibleByRole('button', 'Notifications, 1 unread')).toBeVisible();
  });

  it('AC1: a channel notification goes to Settings › Channels', async () => {
    mockSession(true);
    mockWorkspaces();
    const { reads } = mockList();
    const { router } = renderApp('/');
    const bell = await openBell('Notifications, 2 unread');
    await userEvent.click(await bell.findByRole('button', { name: /needs attention/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/channels'));
    // Already read: nothing is sent.
    expect(reads).toEqual([]);
  });

  it('AC1: "Mark all as read" clears the count', async () => {
    mockSession(true);
    mockWorkspaces();
    const { reads } = mockList();
    renderApp('/');
    const bell = await openBell('Notifications, 2 unread');
    await userEvent.click(await bell.findByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(reads).toEqual([{ all: true }]));
    expect(await findVisibleByRole('button', 'Notifications')).toBeVisible();
    await waitFor(() =>
      expect(bell.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument(),
    );
  });

  it('empty state', async () => {
    mockSession(true);
    mockWorkspaces();
    renderApp('/');
    await openBell('Notifications');
    expect(await findVisibleText('No notifications yet')).toBeVisible();
  });

  it('error state with retry', async () => {
    mockSession(true);
    mockWorkspaces();
    let fail = true;
    worker.use(
      http.get('/v1/notifications', () =>
        fail
          ? apiError(503, 'SERVICE_UNAVAILABLE', 'The service is temporarily unavailable.')
          : HttpResponse.json({ items: [], unreadCount: 0, nextCursor: null }),
      ),
    );
    renderApp('/');
    const bell = await openBell('Notifications');
    expect(
      await bell.findByText('We could not load your notifications', {}, { timeout: 8000 }),
    ).toBeVisible();
    fail = false;
    await userEvent.click(bell.getByRole('button', { name: 'Try again' }));
    expect(await bell.findByText('No notifications yet')).toBeVisible();
  });

  it('AC3: a live notification refreshes the bell and chimes only when sound is on', async () => {
    mockSession(true);
    mockWorkspaces();
    let unread = 0;
    worker.use(
      http.get('/v1/notifications', () =>
        HttpResponse.json({ items: [], unreadCount: unread, nextCursor: null }),
      ),
    );
    const { realtime, queryClient } = renderApp('/');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await settled(queryClient, [WS_A, 'notifications']);
    await settled(queryClient, [WS_A, 'notification-preferences']);
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));

    unread = 1;
    realtime.push('notification.created', {
      workspaceId: WS_A,
      notificationId: N1,
      type: 'new_conversation',
      conversationId: CONV,
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [WS_A, 'notifications'] });
    expect(await findVisibleByRole('button', 'Notifications, 1 unread')).toBeVisible();
    expect(sound.playNotificationSound).toHaveBeenCalledTimes(1);

    // Mentions have no sound switch: no chime.
    unread = 2;
    realtime.push('notification.created', {
      workspaceId: WS_A,
      notificationId: N2,
      type: 'mention',
      conversationId: CONV,
    });
    expect(await findVisibleByRole('button', 'Notifications, 2 unread')).toBeVisible();
    expect(sound.playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it('AC3: sound switched off means no chime', async () => {
    mockSession(true);
    mockWorkspaces();
    const prefs = ownerPreferences();
    prefs.preferences[0]!.channels.sound = false;
    worker.use(http.get('/v1/me/notification-preferences', () => HttpResponse.json(prefs)));
    const { realtime, queryClient } = renderApp('/');
    await settled(queryClient, [WS_A, 'notifications']);
    await settled(queryClient, [WS_A, 'notification-preferences']);
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    realtime.push('notification.created', {
      workspaceId: WS_A,
      notificationId: N1,
      type: 'new_conversation',
      conversationId: CONV,
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(sound.playNotificationSound).not.toHaveBeenCalled();
  });
});

describe('Settings › Notifications (M1-29)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    push.pushState.mockReset().mockResolvedValue('off');
    push.turnOnPush.mockReset().mockResolvedValue('on');
    push.turnOffPush.mockReset().mockResolvedValue('off');
  });

  function mockPrefs(publicKey: string | null = 'BKey') {
    const puts: unknown[] = [];
    let state = ownerPreferences(publicKey);
    worker.use(
      http.get('/v1/me', () =>
        HttpResponse.json({ ...USER, locale: 'en', avatarUrl: null, twoFactorEnabled: false }),
      ),
      http.get('/v1/me/notification-preferences', () => HttpResponse.json(state)),
      http.put('/v1/me/notification-preferences', async ({ request }) => {
        const body = (await request.json()) as {
          event: string;
          channel: string;
          enabled: boolean;
        };
        puts.push(body);
        state = {
          ...state,
          preferences: state.preferences.map((row) =>
            row.event === body.event
              ? { ...row, channels: { ...row.channels, [body.channel]: body.enabled } }
              : row,
          ),
        };
        return HttpResponse.json(state);
      }),
    );
    return { puts };
  }

  const group = async (name: string) =>
    within(await screen.findByRole('group', { name: new RegExp(`^${name}`) }));

  it('AC4: one switch per event and channel; a change sends only that switch', async () => {
    mockSession(true);
    mockWorkspaces();
    const { puts } = mockPrefs();
    renderApp('/settings/profile');
    const assigned = await group('Assigned to me');
    expect(assigned.getByRole('switch', { name: 'In app' })).toBeChecked();
    expect(assigned.queryByRole('switch', { name: 'Sound' })).not.toBeInTheDocument();
    const channel = await group('Channel problems');
    expect(channel.getByRole('switch', { name: 'Email' })).toBeChecked();

    await userEvent.click(assigned.getByRole('switch', { name: 'Browser push' }));
    await waitFor(() =>
      expect(puts).toEqual([{ event: 'assigned', channel: 'push', enabled: true }]),
    );
    await waitFor(() =>
      expect(assigned.getByRole('switch', { name: 'Browser push' })).toBeChecked(),
    );
    // The others are untouched.
    expect(assigned.getByRole('switch', { name: 'In app' })).toBeChecked();
    const newConv = await group('New conversations');
    expect(newConv.getByRole('switch', { name: 'Browser push' })).not.toBeChecked();
  });

  it('AC4: sound cannot be on while in-app is off', async () => {
    mockSession(true);
    mockWorkspaces();
    mockPrefs();
    renderApp('/settings/profile');
    const newConv = await group('New conversations');
    expect(newConv.getByRole('switch', { name: 'Sound' })).toBeChecked();
    await userEvent.click(newConv.getByRole('switch', { name: 'In app' }));
    await waitFor(() => expect(newConv.getByRole('switch', { name: 'Sound' })).not.toBeChecked());
    // Astryx keeps a switch with a disabled message focusable, so the reason can be read.
    expect(newConv.getByRole('switch', { name: 'Sound' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('AC4: an agent without the unassigned queue has no "New conversation" row', async () => {
    mockSession(true);
    mockWorkspaces({ roleInA: 'agent' });
    mockPrefs();
    worker.use(
      http.get('/v1/me/notification-preferences', () => {
        const p = ownerPreferences();
        return HttpResponse.json({
          ...p,
          preferences: p.preferences.filter(
            (r) => r.event !== 'new_conversation' && r.event !== 'channel_needs_attention',
          ),
        });
      }),
    );
    renderApp('/settings/profile');
    await group('Assigned to me');
    expect(screen.queryByRole('group', { name: /^New conversations/ })).not.toBeInTheDocument();
  });

  it('AC2: browser push is turned on only after a click, and can be turned off', async () => {
    mockSession(true);
    mockWorkspaces();
    mockPrefs('BKey');
    renderApp('/settings/profile');
    expect(await findVisibleText(/^Off\. Turn it on/)).toBeVisible();
    expect(push.turnOnPush).not.toHaveBeenCalled();
    await userEvent.click(await findVisibleByRole('button', 'Turn on browser push'));
    expect(push.turnOnPush).toHaveBeenCalledWith('BKey');
    expect(await findVisibleText(/On for this browser/)).toBeVisible();
    await userEvent.click(await findVisibleByRole('button', 'Turn off on this device'));
    expect(push.turnOffPush).toHaveBeenCalled();
    expect(await findVisibleText(/^Off\. Turn it on/)).toBeVisible();
  });

  it.each([
    ['blocked', /Notifications are blocked/],
    ['unsupported', /cannot show push/],
    ['unavailable', /not set up on this server/],
  ] as const)('AC2: push state "%s" explains itself and offers no button', async (state, text) => {
    mockSession(true);
    mockWorkspaces();
    mockPrefs(state === 'unavailable' ? null : 'BKey');
    push.pushState.mockResolvedValue(state);
    renderApp('/settings/profile');
    expect(await findVisibleText(text)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Turn on browser push' })).not.toBeInTheDocument();
  });
});
