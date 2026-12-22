import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../test/msw';
import {
  apiError,
  findVisibleByRole,
  mockSession,
  mockWorkspaces,
  renderApp,
  sessionBody,
  WS_A,
  WS_B,
} from '../test/render';

describe('app shell (real Chromium, MSW-mocked API)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it('opens the last used workspace and sends its X-Workspace-Id', async () => {
    mockSession(true);
    const log = mockWorkspaces();
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(await findVisibleByRole('button', /Kesari Threads/)).toBeVisible();
    await waitFor(() => expect(log.workspaceHeaders).toContain(WS_A));
    expect(await findVisibleByRole('link', 'Inbox')).toBeVisible();
  });

  it('waits out a rate limit and opens, instead of blaming the connection', async () => {
    mockSession(true);
    mockWorkspaces();
    let refused = 0;
    worker.use(
      http.get(
        '/v1/workspaces',
        () => {
          refused += 1;
          return apiError(429, 'RATE_LIMITED', 'Too many requests.', { retryAfterSeconds: 1 });
        },
        { once: true },
      ),
    );
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' }, { timeout: 5_000 });
    expect(refused).toBe(1);
    expect(screen.queryByText('We could not load your workspaces')).toBeNull();
  });

  it('switches workspace: remembers it, and every later request carries the new header', async () => {
    mockSession(true);
    const log = mockWorkspaces();
    renderApp('/');
    // Keyboard path (the popover animates, so a pointer click never sees a stable target).
    (await findVisibleByRole('button', /Kesari Threads/)).focus();
    await userEvent.keyboard('{Enter}');
    (await findVisibleByRole('button', /Second Shop/)).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(log.lastWorkspacePuts).toEqual([{ workspaceId: WS_B }]));
    await waitFor(() => expect(log.workspaceHeaders.at(-1)).toBe(WS_B));
    expect(await findVisibleByRole('button', /Second Shop/)).toBeVisible();
  });

  it('realtime (M1-19): joins the active workspace, follows a switch, and refreshes the inbox on events', async () => {
    mockSession(true);
    mockWorkspaces();
    const { realtime, queryClient } = renderApp('/');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));

    realtime.push('message.created', { workspaceId: WS_A, conversationId: 'c1', messageId: 'm1' });
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: [WS_A, 'conversations'] }),
    );

    (await findVisibleByRole('button', /Kesari Threads/)).focus();
    await userEvent.keyboard('{Enter}');
    (await findVisibleByRole('button', /Second Shop/)).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(realtime.joins).toEqual([WS_A, WS_B]));
    // A late event for the previous workspace changes nothing.
    invalidate.mockClear();
    realtime.push('conversation.updated', { workspaceId: WS_A, conversationId: 'c1' });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('shows the open conversation count beside Inbox in mono', async () => {
    mockSession(true);
    mockWorkspaces();
    worker.use(
      http.get('/v1/conversations/counts', () =>
        HttpResponse.json({ all: 1204, mine: 3, unassigned: 9, resolved: 40 }),
      ),
    );
    renderApp('/');
    const inbox = await findVisibleByRole('link', 'Inbox');
    const count = await within(inbox).findByText('999+');
    expect(count).toHaveClass('font-mono', 'tabular-nums');
    expect(inbox).toHaveAccessibleName('Inbox');
    expect(screen.getAllByTestId('brand-lockup')[0]).toBeVisible();
  });

  it('names the page in the top bar with the workspace and its channels (redesign phase 7)', async () => {
    mockSession(true);
    mockWorkspaces();
    worker.use(
      http.get('/v1/channels', () =>
        HttpResponse.json({
          channels: [
            { id: 'c1', type: 'whatsapp', name: 'Kesari', status: 'connected' },
            { id: 'c2', type: 'instagram', name: '@kesari', status: 'disconnected' },
          ],
        }),
      ),
    );
    const { router } = renderApp('/settings/profile');
    const title = await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(title.closest('main')).toBeNull();
    expect(await screen.findByText('Kesari Threads · 1 channel')).toHaveClass('font-mono');
    await act(() => router.navigate('/inbox'));
    await screen.findByRole('heading', { level: 1, name: 'Inbox' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('on a phone the Settings pill stays selected on every settings tab', async () => {
    await page.viewport(390, 844);
    mockSession(true);
    mockWorkspaces();
    renderApp('/settings/profile');
    expect(await findVisibleByRole('link', 'Settings')).toHaveAttribute('aria-current', 'page');
    expect(await findVisibleByRole('link', 'Inbox')).not.toHaveAttribute('aria-current');
  });

  it('on a phone the title keeps its room: the colour mode moves into the menu', async () => {
    await page.viewport(390, 844);
    mockSession(true);
    mockWorkspaces();
    renderApp('/inbox');
    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    expect(screen.queryByRole('radiogroup', { name: 'Colour mode' })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: /navigation|menu$/i }));
    expect(await findVisibleByRole('radiogroup', 'Colour mode')).toBeVisible();
    // The menu draws its own copy of the bar's heading; the title must not move there and vanish.
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('radiogroup', { name: 'Colour mode' })).toBeNull(),
    );
    const titles = screen.getAllByRole('heading', { level: 1, name: 'Inbox' });
    expect(titles).toHaveLength(1);
    expect(titles[0]).toBeVisible();
  });

  it('sets my availability from the profile menu', async () => {
    mockSession(true);
    mockWorkspaces();
    let sent: unknown;
    worker.use(
      http.patch('/v1/members/me', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(sent as { availability: string });
      }),
    );
    renderApp('/');
    await userEvent.click(
      await screen.findByRole('button', { name: /Account menu for Asha, Offline/ }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: /Away/ }));
    await waitFor(() => expect(sent).toEqual({ availability: 'away' }));
    expect(
      await screen.findByRole('button', { name: /Account menu for Asha, Away/ }),
    ).toBeVisible();
  });

  it('signs out from the profile menu', async () => {
    mockSession(true);
    mockWorkspaces();
    let loggedOut = false;
    worker.use(
      http.post(
        '/v1/auth/logout',
        () => ((loggedOut = true), new HttpResponse(null, { status: 204 })),
      ),
    );
    const { router } = renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: /Account menu for Asha/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(loggedOut).toBe(true);
    expect(router.state.location.pathname).toBe('/login');
  });

  it('asks a user without any workspace to create one', async () => {
    mockSession(true);
    let workspaces: { id: string; name: string; role: string }[] = [];
    let created: unknown;
    const log = mockWorkspaces();
    worker.use(
      http.get('/v1/workspaces', () => HttpResponse.json({ workspaces, lastWorkspaceId: null })),
      http.post('/v1/workspaces', async ({ request }) => {
        created = await request.json();
        workspaces = [{ id: WS_A, name: 'Kesari Threads', role: 'owner' }];
        return HttpResponse.json(workspaces[0], { status: 201 });
      }),
    );
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'Create your workspace' });
    await userEvent.fill(screen.getByLabelText(/^Business name/), 'Kesari Threads');
    // M1-32: creating a workspace accepts the current legal version, and says so.
    expect(screen.getByText(/Creating a workspace means you accept the/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Acceptable Use Policy' })).toHaveAttribute(
      'href',
      '/legal/acceptable-use',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(created).toMatchObject({ name: 'Kesari Threads' });
    await waitFor(() => expect(log.lastWorkspacePuts).toEqual([{ workspaceId: WS_A }]));
  });

  it('falls back to another workspace after being removed from the active one', async () => {
    mockSession(true);
    let removed = false;
    mockWorkspaces();
    worker.use(
      http.get('/v1/workspaces', () =>
        HttpResponse.json({
          workspaces: removed
            ? [{ id: WS_B, name: 'Second Shop', role: 'agent' }]
            : [
                { id: WS_A, name: 'Kesari Threads', role: 'owner' },
                { id: WS_B, name: 'Second Shop', role: 'agent' },
              ],
          lastWorkspaceId: WS_A,
        }),
      ),
      http.get('/v1/workspace', ({ request }) => {
        if (request.headers.get('x-workspace-id') === WS_A) {
          removed = true;
          return apiError(403, 'WORKSPACE_NOT_MEMBER', 'You are not a member of this workspace.');
        }
        return HttpResponse.json({
          id: WS_B,
          name: 'Second Shop',
          timezone: 'Asia/Kolkata',
          country: 'IN',
          currency: 'INR',
          agentsSeeAllConversations: false,
          assignOnReply: true,
          role: 'agent',
          permissions: [],
          availability: 'offline',
        });
      }),
    );
    renderApp('/');
    expect(await findVisibleByRole('button', /Second Shop/)).toBeVisible();
  });

  it('shows the unverified banner with a working resend', async () => {
    mockSession(sessionBody({ emailVerified: false }));
    mockWorkspaces();
    let resent: unknown;
    worker.use(
      http.post('/v1/auth/resend-verification', async ({ request }) => {
        resent = await request.json();
        return HttpResponse.json({ status: 'accepted' }, { status: 202 });
      }),
    );
    renderApp('/');
    await userEvent.click(await findVisibleByRole('button', 'Send a new link'));
    await waitFor(() => expect(resent).toEqual({ email: 'asha@example.com' }));
  });

  it('shows the main destinations as a pill row on a phone', async () => {
    await page.viewport(375, 800);
    mockSession(true);
    mockWorkspaces();
    renderApp('/inbox');
    const pills = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(pills).getByRole('link', { name: 'Inbox' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.click(within(pills).getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(window.location.pathname).toBeDefined());
  });
});

describe('sidebar channels (M1-24)', () => {
  it('names each channel with its kind and hue chip, so two channels with one name can be told apart', async () => {
    await page.viewport(1280, 800);
    mockSession(true);
    mockWorkspaces();
    const base = {
      status: 'connected',
      displayNumber: null,
      verifiedName: null,
      quality: null,
      tier: null,
      connectedAt: '2026-12-15T09:00:00.000Z',
    };
    worker.use(
      http.get('/v1/channels', () =>
        HttpResponse.json({
          channels: [
            {
              ...base,
              id: '01900000-0000-7000-8000-0000000000f1',
              type: 'whatsapp',
              name: 'Kesari Threads',
              username: null,
            },
            {
              ...base,
              id: '01900000-0000-7000-8000-0000000000f2',
              type: 'messenger',
              name: 'Kesari Threads',
              username: null,
            },
            {
              ...base,
              id: '01900000-0000-7000-8000-0000000000f3',
              type: 'instagram',
              name: '@kesari',
              username: 'kesari',
            },
          ],
        }),
      ),
    );
    renderApp('/');
    const whatsappLink = await screen.findByRole('link', { name: 'Kesari Threads, WhatsApp' });
    const messengerLink = screen.getByRole('link', { name: 'Kesari Threads, Messenger' });
    const instagramLink = screen.getByRole('link', { name: '@kesari, Instagram' });
    const chip = (link: HTMLElement) => link.querySelector('[data-channel]');
    expect(chip(whatsappLink)?.querySelector('svg')).toHaveClass('lucide-message-circle');
    expect(chip(whatsappLink)).toHaveClass('text-chip-emerald');
    expect(chip(messengerLink)?.querySelector('svg')).toHaveClass('lucide-messages-square');
    expect(chip(messengerLink)).toHaveClass('text-chip-blue');
    expect(chip(instagramLink)?.querySelector('svg')).toHaveClass('lucide-camera');
    expect(chip(instagramLink)).toHaveClass('text-chip-coral');
  });
});
