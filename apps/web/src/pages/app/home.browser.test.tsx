import type { ChannelResponse, HomeSummary } from '@setubandh/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  mockSession,
  mockWorkspaces,
  renderApp,
  WS_A,
} from '../../test/render';

// M1-28: Home (real Chromium, MSW-mocked API).

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const MIN = 60_000;

const CHANNEL: ChannelResponse = {
  id: id(0xe1),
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
};

const ago = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString();
const inMinutes = (minutes: number) => ago(-minutes);

const CHECKLIST_OPEN = {
  emailVerified: true,
  whatsappConnected: true,
  metaConnected: false,
  teammateInvited: false,
  firstReplySent: false,
};

function summary(overrides: Partial<HomeSummary> = {}): HomeSummary {
  return {
    metrics: {
      openCount: 12,
      unassignedCount: 4,
      newToday: 3,
      medianFirstReplySeconds: 80 * 60,
      firstReplySample: 9,
      computedAt: '2026-12-20T08:35:00.000Z',
    },
    waiting: {
      total: 3,
      items: [
        {
          conversationId: id(0xc1),
          contactName: 'Meera Iyer',
          channelType: 'whatsapp',
          preview: 'Is the silk dupatta in stock?',
          waitingSince: ago(75),
          windowExpiresAt: inMinutes(24 * 60 - 75),
        },
        {
          conversationId: id(0xc2),
          contactName: 'Arjun Mehta',
          channelType: 'instagram',
          preview: 'Loved the lehenga',
          waitingSince: ago(20),
          windowExpiresAt: inMinutes(45),
        },
        {
          conversationId: id(0xc3),
          contactName: 'Riya Shah',
          channelType: 'messenger',
          preview: null,
          waitingSince: ago(5),
          windowExpiresAt: null,
        },
      ],
    },
    checklist: CHECKLIST_OPEN,
    ...overrides,
  };
}

function mockHome(
  options: { channels?: ChannelResponse[]; summary?: () => HomeSummary; status?: number } = {},
) {
  const calls = { home: 0 };
  worker.use(
    http.get('/v1/channels', () => HttpResponse.json({ channels: options.channels ?? [CHANNEL] })),
    http.get('/v1/home/summary', () => {
      calls.home += 1;
      if (options.status) return apiError(options.status, 'INTERNAL', 'Broken');
      return HttpResponse.json(options.summary ? options.summary() : summary());
    }),
  );
  return calls;
}

const section = async (name: string) => within(await findVisibleByRole('region', name));

describe('Home (M1-28)', () => {
  beforeEach(async () => {
    await page.viewport(1440, 1000);
    mockSession(true);
    mockWorkspaces();
  });

  it('shows today’s four numbers with when they were computed', async () => {
    mockHome();
    renderApp('/');
    const today = await section('Today');
    expect(await today.findByText('12')).toBeVisible();
    expect(today.getByText('Open conversations')).toBeVisible();
    expect(today.getByText('4')).toBeVisible();
    expect(today.getByText('3')).toBeVisible();
    expect(today.getByText('1 h 20 min')).toBeVisible();
    expect(today.getByText('Last 7 days, 9 conversations')).toBeVisible();
    expect(today.getByText(/^Updated /)).toBeVisible();
    // The one ink action of the page.
    expect(await findVisibleByRole('link', 'Open inbox')).toHaveAttribute('href', '/inbox');
  });

  it('redesign: greets by part of day, features open conversations, ranks the waiting list and strips the checklist', async () => {
    mockHome();
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(await screen.findByText(/^Good (morning|afternoon|evening), Asha$/)).toBeVisible();
    expect(await screen.findByText(/· 3 waiting$/)).toHaveClass('font-mono');
    const today = await section('Today');
    const open = await today.findByText('12');
    expect(open).toHaveClass('font-mono', 'tabular-nums');
    expect(open.closest('section')).toHaveClass('bg-tint-amber');
    const waiting = await section('Waiting for a reply');
    expect(waiting.getByText('01')).toBeVisible();
    expect(waiting.getByText('03')).toBeVisible();
    const strip = screen.getByTestId('setup-strip');
    expect(strip.querySelectorAll('[data-done="true"]')).toHaveLength(2);
    expect(strip.querySelectorAll('[data-done="false"]')).toHaveLength(3);
  });

  it('says when the numbers will appear before the first rollup', async () => {
    mockHome({
      summary: () => summary({ metrics: null }),
    });
    renderApp('/');
    const today = await section('Today');
    expect(await today.findByText('Numbers appear within 5 minutes.')).toBeVisible();
  });

  it('the waiting list: oldest first, pills by age, rows link to the thread', async () => {
    mockHome();
    renderApp('/');
    const waiting = await section('Waiting for a reply');
    const links = await waiting.findAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      `/inbox/${id(0xc1)}`,
      `/inbox/${id(0xc2)}`,
      `/inbox/${id(0xc3)}`,
    ]);
    // The pill's text says how long; its accessible row text says it too.
    expect(waiting.getByText('1 h 15 min')).toBeVisible();
    expect(waiting.getByText('20 min')).toBeVisible();
    expect(waiting.getByText('5 min')).toBeVisible();
    expect(links[0]).toHaveAccessibleName(/Meera Iyer.*Waiting 1 h 15 min/);
    expect(waiting.getByText('3 customers')).toBeVisible();
    // Redesign phase 7: the reply window drains around the customer, and words say when it is short.
    expect(
      links.map((l) =>
        l.closest('li')?.querySelector('[data-window-tone]')?.getAttribute('data-window-tone'),
      ),
    ).toEqual(['open', 'warning', 'none']);
    expect(links[1]).toHaveAccessibleName(/4[45] min left/);
  });

  it('says so when nobody is waiting', async () => {
    mockHome({ summary: () => summary({ waiting: { total: 0, items: [] } }) });
    renderApp('/');
    const waiting = await section('Waiting for a reply');
    expect(
      await waiting.findByText('Nobody is waiting. Every customer has an answer.'),
    ).toBeVisible();
  });

  it('links to the inbox when more customers wait than the ten shown', async () => {
    const base = summary();
    mockHome({ summary: () => ({ ...base, waiting: { ...base.waiting, total: 14 } }) });
    renderApp('/');
    expect(await findVisibleByRole('link', 'See all 14 in the Inbox')).toHaveAttribute(
      'href',
      '/inbox',
    );
  });

  it('AC: checklist items tick themselves as the actions happen (a realtime event refetches)', async () => {
    let checklist = { ...CHECKLIST_OPEN };
    const calls = mockHome({ summary: () => summary({ checklist }) });
    const { realtime } = renderApp('/');
    const setup = await section('Finish setting up');
    expect(await setup.findByText('2 of 5 done')).toBeVisible();
    expect(setup.getByRole('link', { name: 'Invite a teammate' })).toHaveAttribute(
      'href',
      '/settings/members',
    );
    expect(setup.getByRole('link', { name: 'Connect Facebook or Instagram' })).toHaveAttribute(
      'href',
      '/settings/channels',
    );
    // Done is said in words, not only by the check.
    expect(setup.getAllByText('Done')).toHaveLength(2);

    realtime.serverConnects();
    const before = calls.home;
    checklist = { ...checklist, firstReplySent: true, teammateInvited: true };
    realtime.push('conversation.updated', { workspaceId: WS_A, conversationId: id(0xc1) });
    await waitFor(() => expect(calls.home).toBeGreaterThan(before));
    expect(await setup.findByText('4 of 5 done')).toBeVisible();
    expect(setup.queryByRole('link', { name: 'Invite a teammate' })).toBeNull();
  });

  it('hides the checklist once every step is done, and for members without it', async () => {
    mockHome({
      summary: () =>
        summary({
          checklist: {
            emailVerified: true,
            whatsappConnected: true,
            metaConnected: true,
            teammateInvited: true,
            firstReplySent: true,
          },
        }),
    });
    renderApp('/');
    await section('Today');
    expect(screen.queryByRole('region', { name: 'Finish setting up' })).toBeNull();
  });

  it('offers to send the verification link again', async () => {
    let resent = 0;
    worker.use(
      http.post('/v1/auth/resend-verification', () => {
        resent += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    mockHome({
      summary: () => summary({ checklist: { ...CHECKLIST_OPEN, emailVerified: false } }),
    });
    renderApp('/');
    const setup = await section('Finish setting up');
    (await setup.findByRole('button', { name: 'Send the link again' })).click();
    expect(await setup.findByText(/^Sent to /)).toBeVisible();
    expect(resent).toBe(1);
  });

  it('shows each active channel’s health, with a way to fix one that needs attention', async () => {
    mockHome({
      channels: [
        CHANNEL,
        {
          ...CHANNEL,
          id: id(0xe2),
          type: 'messenger',
          name: 'Kesari Page',
          status: 'needs_attention',
          statusReason: 'token_invalid',
          displayNumber: null,
          quality: null,
          tier: null,
        },
        { ...CHANNEL, id: id(0xe3), name: 'Old number', status: 'disconnected' },
      ],
    });
    renderApp('/');
    const channels = await section('Channels');
    expect(
      await channels.findByRole('heading', { level: 3, name: 'Kesari Threads' }),
    ).toBeVisible();
    expect(channels.getByRole('heading', { level: 3, name: 'Kesari Page' })).toBeVisible();
    expect(channels.queryByRole('heading', { level: 3, name: 'Old number' })).toBeNull();
    expect(channels.getByRole('link', { name: 'Fix in Settings' })).toHaveAttribute(
      'href',
      '/settings/channels',
    );
    // Health only: Reconnect and Disconnect stay in Settings.
    expect(channels.queryByRole('button', { name: /Reconnect|^Actions for/ })).toBeNull();
  });

  it('with no active channel: the first-channel state, and no Open inbox', async () => {
    mockHome({ channels: [] });
    renderApp('/');
    expect(await findVisibleByRole('heading', 'Connect your first channel')).toBeVisible();
    expect(await findVisibleByRole('link', 'Connect WhatsApp')).toHaveAttribute(
      'href',
      '/settings/channels',
    );
    expect(await findVisibleByRole('link', 'Connect Facebook or Instagram')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Open inbox' })).toBeNull();
  });

  it('a failed load offers a retry', async () => {
    mockHome({ status: 500 });
    renderApp('/');
    expect(
      await screen.findByText('Home did not load.', undefined, { timeout: 15_000 }),
    ).toBeVisible();
    mockHome();
    (await findVisibleByRole('button', 'Try again')).click();
    expect(await section('Today')).toBeTruthy();
  });
});
