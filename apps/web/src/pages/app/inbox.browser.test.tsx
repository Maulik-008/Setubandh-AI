import type { ConversationListItem } from '@setubandh/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  findVisibleText,
  mockSession,
  mockWorkspaces,
  renderApp,
  WS_A,
} from '../../test/render';

// M1-20: the inbox list (real Chromium, MSW-mocked API).

const CHANNEL_ID = '01900000-0000-7000-8000-0000000000e1';
const OUTLET_ID = '01900000-0000-7000-8000-0000000000e2';
const CHANNELS = [
  { id: CHANNEL_ID, type: 'whatsapp', name: 'Kesari Threads', status: 'connected' },
  { id: OUTLET_ID, type: 'whatsapp', name: 'Kesari Outlet', status: 'connected' },
].map((c) => ({
  ...c,
  displayNumber: '+91 98123 45678',
  verifiedName: c.name,
  quality: 'GREEN',
  tier: 'TIER_1K',
  connectedAt: '2026-12-15T09:00:00.000Z',
}));

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

function conversation(
  n: number,
  overrides: Partial<ConversationListItem> = {},
): ConversationListItem {
  return {
    id: id(0x1000 + n),
    status: 'open',
    channel: { id: CHANNEL_ID, type: 'whatsapp', name: 'Kesari Threads', status: 'connected' },
    contact: {
      id: id(0x9000 + n),
      name: `Customer ${n}`,
      phone: `+9198000${String(n).padStart(5, '0')}`,
    },
    assignee: null,
    lastMessagePreview: `Message ${n}`,
    lastActivityAt: new Date(Date.UTC(2026, 11, 19, 9, 0) - n * 60_000).toISOString(),
    unreadCount: 0,
    // M1-22: an open window, so rows carry no "Window closed" chip unless a test asks for one.
    windowExpiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(),
    ...overrides,
  };
}

const COUNTS = { all: 3, mine: 1, unassigned: 2, resolved: 4 };

interface Log {
  lists: URLSearchParams[];
  counts: URLSearchParams[];
  reads: string[];
}

/** Serve `rows` in pages of `limit`, with a numeric cursor; log every request. */
function mockInbox(rows: ConversationListItem[], options: { channels?: object[] } = {}): Log {
  const log: Log = { lists: [], counts: [], reads: [] };
  worker.use(
    http.get('/v1/channels', () => HttpResponse.json({ channels: options.channels ?? CHANNELS })),
    http.get('/v1/conversations', ({ request }) => {
      const params = new URL(request.url).searchParams;
      log.lists.push(params);
      const q = params.get('q');
      const matching = q
        ? rows.filter((r) => `${r.contact.name} ${r.lastMessagePreview}`.toLowerCase().includes(q))
        : rows;
      const start = Number(params.get('cursor') ?? 0);
      const limit = Number(params.get('limit') ?? 50);
      const end = start + limit;
      return HttpResponse.json({
        // A read clears the count for everyone (M1-20), so later fetches show it cleared.
        data: matching
          .slice(start, end)
          .map((r) => (log.reads.includes(r.id) ? { ...r, unreadCount: 0 } : r)),
        nextCursor: end < matching.length ? String(end) : null,
      });
    }),
    http.get('/v1/conversations/counts', ({ request }) => {
      log.counts.push(new URL(request.url).searchParams);
      return HttpResponse.json(COUNTS);
    }),
    // The open conversation (M1-21): its header and an empty thread.
    http.get('/v1/conversations/:id', ({ params }) => {
      const row = rows.find((r) => r.id === params.id);
      if (!row) return new HttpResponse(null, { status: 404 });
      return HttpResponse.json(log.reads.includes(row.id) ? { ...row, unreadCount: 0 } : row);
    }),
    http.get('/v1/conversations/:id/messages', () =>
      HttpResponse.json({ data: [], nextCursor: null }),
    ),
    http.get('/v1/conversations/:id/notes', () => HttpResponse.json({ data: [] })),
    http.get('/v1/canned-responses', () => HttpResponse.json({ data: [] })),
    http.post('/v1/conversations/:id/read', ({ params }) => {
      log.reads.push(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return log;
}

const list = () => screen.findByRole('navigation', { name: 'Conversations' });
const renderedRows = async () => within(await list()).getAllByRole('listitem');

describe('inbox list (M1-20)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('shows rows newest first, with unread count, assignee, and the view counts', async () => {
    mockInbox([
      conversation(1, { unreadCount: 3 }),
      conversation(2, { assignee: { membershipId: id(0x77), name: 'Ravi Kumar' } }),
      conversation(3, { lastMessagePreview: null }),
    ]);
    renderApp('/inbox');
    const rows = await renderedRows();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Customer 1');
    expect(rows[0]).toHaveTextContent('3 unread messages.');
    expect(rows[1]).toHaveTextContent('Assigned to Ravi Kumar.');
    expect(rows[2]).toHaveTextContent('No messages yet');

    const tabs = await screen.findByRole('tablist', { name: 'Views' });
    const all = within(tabs).getByRole('tab', { name: /All/ });
    expect(all).toHaveAttribute('aria-selected', 'true');
    await waitFor(() =>
      expect(within(tabs).getByRole('tab', { name: /Resolved/ })).toHaveTextContent('4'),
    );
    expect(within(tabs).getByRole('tab', { name: /Unassigned/ })).toHaveTextContent('2');
  });

  it('redesign: each row draws its 24-hour window as a ring, says "left" under 2 hours, and the header sums it up', async () => {
    mockInbox([
      conversation(1, { windowExpiresAt: new Date(Date.now() + 90 * 60_000).toISOString() }),
      conversation(2),
      conversation(3, { windowExpiresAt: new Date(Date.now() - 60_000).toISOString() }),
      conversation(4, {
        status: 'resolved',
        contact: { id: id(0x9004), name: 'Visitor #1239', phone: null },
      }),
    ]);
    renderApp('/inbox');
    const rows = await renderedRows();
    const tone = (row: HTMLElement | undefined) =>
      row?.querySelector('[data-window-tone]')?.getAttribute('data-window-tone');
    expect(tone(rows[0])).toBe('warning');
    expect(rows[0]).toHaveTextContent('1 h left');
    expect(tone(rows[1])).toBe('open');
    expect(tone(rows[2])).toBe('closed');
    expect(rows[2]).toHaveTextContent('Window closed');
    // Resolved: no urgency; initials come from letters only (not "V#").
    expect(tone(rows[3])).toBe('none');
    // Astryx draws initials as generated content on the fallback plate.
    const plate = rows[3]!.querySelector('.astryx-avatar-fallback') as HTMLElement;
    const drawn = ['::before', '::after'].map((p) => getComputedStyle(plate, p).content).join(' ');
    expect(drawn).toContain('"V"');
    expect(await screen.findByText('3 open · 2 unassigned')).toHaveClass('font-mono');
  });

  it('a view tab and the channel filter go into the URL and the request', async () => {
    const log = mockInbox([conversation(1)]);
    const { router } = renderApp('/inbox');
    await renderedRows();

    await userEvent.click(
      within(await screen.findByRole('tablist', { name: 'Views' })).getByRole('tab', {
        name: /Mine/,
      }),
    );
    await waitFor(() => expect(router.state.location.search).toBe('?view=mine'));
    await waitFor(() => expect(log.lists.at(-1)?.get('view')).toBe('mine'));

    // Redesign: channels are pill radios in a "Channel" group, named with their kind.
    const group = await screen.findByRole('group', { name: 'Channel' });
    expect(within(group).getByRole('radio', { name: 'All channels' })).toBeChecked();
    // The radio itself is visually hidden; a person taps the pill (its label).
    await userEvent.click(within(group).getByText('Kesari Outlet'));
    await waitFor(() =>
      expect(router.state.location.search).toBe(`?view=mine&channel=${OUTLET_ID}`),
    );
    await waitFor(() => expect(log.lists.at(-1)?.get('channelId')).toBe(OUTLET_ID));
    expect(within(group).getByRole('radio', { name: 'Kesari Outlet, WhatsApp' })).toBeChecked();
    // Counts follow the channel filter.
    await waitFor(() => expect(log.counts.at(-1)?.get('channelId')).toBe(OUTLET_ID));
  });

  it('AC: search finds a conversation by a word from a message (debounced, in the URL)', async () => {
    const log = mockInbox([
      conversation(1, { lastMessagePreview: 'Is the silk dupatta in stock?' }),
      conversation(2, { lastMessagePreview: 'Where is my order?' }),
    ]);
    const { router } = renderApp('/inbox');
    await renderedRows();
    const before = log.lists.length;

    await userEvent.type(await findVisibleByRole('searchbox', 'Search conversations'), 'dupatta');
    await waitFor(() => expect(router.state.location.search).toBe('?q=dupatta'));
    // One request for the whole word, not one per key.
    const searches = () => log.lists.slice(before).filter((p) => p.has('q'));
    await waitFor(() => expect(searches().map((p) => p.get('q'))).toEqual(['dupatta']));
    await waitFor(async () => expect(await renderedRows()).toHaveLength(1));
    expect((await renderedRows())[0]).toHaveTextContent('Customer 1');
  });

  it('a search with no match shows its own empty state', async () => {
    mockInbox([conversation(1)]);
    renderApp('/inbox?q=nothing');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'No conversations match' }),
    ).toBeVisible();
  });

  it('with no channel connected, the empty state points to Settings › Channels', async () => {
    mockInbox([], { channels: [] });
    renderApp('/inbox');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'No conversations yet' }),
    ).toBeVisible();
    expect(await findVisibleByRole('link', 'See channels')).toHaveAttribute(
      'href',
      '/settings/channels',
    );
  });

  it('AC: opening a conversation clears its unread count and tells the server', async () => {
    const log = mockInbox([conversation(1, { unreadCount: 2 }), conversation(2)]);
    const { router } = renderApp('/inbox');
    const [first] = await renderedRows();
    expect(first).toHaveTextContent('2 unread messages.');

    await userEvent.click(within(first!).getByRole('link'));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/inbox/${id(0x1001)}`));
    await waitFor(() => expect(log.reads).toEqual([id(0x1001)]));
    await waitFor(async () => expect((await renderedRows())[0]).not.toHaveTextContent('unread'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Customer 1' })).toBeVisible();
  });

  it('messages that arrive in the open conversation are read at once, but not behind another tab', async () => {
    let unread = 0;
    let at = '2026-12-19T10:00:00.000Z';
    const log = mockInbox([conversation(1)]);
    worker.use(
      http.get('/v1/conversations/:id', () =>
        HttpResponse.json(conversation(1, { unreadCount: unread, lastActivityAt: at })),
      ),
      http.post('/v1/conversations/:id/read', ({ params }) => {
        log.reads.push(String(params.id));
        unread = 0;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { realtime } = renderApp(`/inbox/${id(0x1001)}`);
    await screen.findByRole('heading', { level: 2, name: 'Customer 1' });
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    // Nothing to clear yet, so nothing is sent.
    expect(log.reads).toEqual([]);
    const arrives = (minute: number) => {
      unread = 1;
      at = `2026-12-19T10:0${minute}:00.000Z`;
      realtime.push('message.created', {
        workspaceId: WS_A,
        conversationId: id(0x1001),
        messageId: id(0x9000 + minute),
      });
    };
    arrives(1);
    await waitFor(() => expect(log.reads).toHaveLength(1));

    visibility.mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    arrives(2);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(log.reads).toHaveLength(1);
    visibility.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(log.reads).toHaveLength(2));
    visibility.mockRestore();
  });

  it('a failed load shows an error with a retry that works', async () => {
    let fail = true;
    mockInbox([conversation(1)]);
    worker.use(
      http.get('/v1/conversations', () =>
        fail ? apiError(500, 'INTERNAL', 'Something went wrong on our side.') : undefined,
      ),
    );
    renderApp('/inbox');
    expect(await findVisibleText('Check your connection, then try again.')).toBeVisible();
    fail = false;
    await userEvent.click(await findVisibleByRole('button', 'Try again'));
    expect(await renderedRows()).toHaveLength(1);
  });

  it('a refetch that fails keeps the list on screen', async () => {
    let fail = false;
    let refused = 0;
    mockInbox([conversation(1)]);
    worker.use(
      http.get('/v1/conversations', () => {
        if (!fail) return undefined;
        refused += 1;
        return apiError(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.');
      }),
    );
    const { realtime } = renderApp('/inbox');
    await renderedRows();
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    fail = true;
    realtime.push('message.created', {
      workspaceId: WS_A,
      conversationId: id(0x1001),
      messageId: 'm1',
    });
    await waitFor(() => expect(refused).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await renderedRows()).toHaveLength(1);
    expect(screen.queryByText('Check your connection, then try again.')).toBeNull();
  });

  it('a next page that fails says so once, and loads on request', async () => {
    let fail = true;
    let asked = 0;
    mockInbox(Array.from({ length: 60 }, (_, i) => conversation(i + 1)));
    worker.use(
      http.get('/v1/conversations', ({ request }) => {
        if (!new URL(request.url).searchParams.get('cursor')) return undefined;
        asked += 1;
        // An error that is not tried again by itself (a rate limit is, see api/retry.test.ts).
        return fail ? apiError(403, 'FORBIDDEN', 'Not allowed.') : undefined;
      }),
    );
    renderApp('/inbox');
    const nav = await list();
    await renderedRows();
    nav.scrollTop = nav.scrollHeight;
    expect(await screen.findByText('The next conversations did not load.')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked).toBe(1);
    fail = false;
    await userEvent.click(within(nav).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toBe(2));
    await waitFor(() =>
      expect(screen.queryByText('The next conversations did not load.')).toBeNull(),
    );
  });

  it('AC: thousands of conversations: few rows in the DOM, next pages load while scrolling', async () => {
    const log = mockInbox(Array.from({ length: 5000 }, (_, n) => conversation(n)));
    renderApp('/inbox');
    const nav = await list();
    await waitFor(async () => expect((await renderedRows()).length).toBeGreaterThan(5));
    expect((await renderedRows()).length).toBeLessThan(40);

    for (let i = 0; i < 6; i += 1) {
      const pages = log.lists.length;
      // Keep scrolling to the end until the next page is asked for (the last one may still be
      // rendering, which moves the end down).
      await waitFor(() => {
        nav.scrollTop = nav.scrollHeight;
        nav.dispatchEvent(new Event('scroll'));
        expect(log.lists.length).toBeGreaterThan(pages);
      });
    }
    expect(log.lists.map((p) => p.get('cursor'))).toEqual([
      null,
      '50',
      '100',
      '150',
      '200',
      '250',
      '300',
    ]);
    expect((await renderedRows()).length).toBeLessThan(40);
    // The screen reader still hears the position in the whole list.
    // (Wait for the last page asked for to render: the request can land before its rows do.)
    await waitFor(async () => {
      nav.scrollTop = nav.scrollHeight;
      nav.dispatchEvent(new Event('scroll'));
      const last = (await renderedRows()).at(-1)!;
      expect(Number(last.getAttribute('aria-posinset'))).toBeGreaterThan(300);
    });
  });

  it('a new conversation slides in at the top once; the rows already there stay put (redesign phase 7)', async () => {
    const rows = [conversation(2), conversation(3)];
    mockInbox(rows);
    const { realtime } = renderApp('/inbox');
    await screen.findByText('Customer 2');
    expect(document.querySelectorAll('[class*="animate-row-in"]')).toHaveLength(0);
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    rows.unshift(conversation(1));
    realtime.push('message.created', {
      workspaceId: WS_A,
      conversationId: rows[0]!.id,
      messageId: 'm1',
    });
    const arrived = (await screen.findByText('Customer 1')).closest('li')!;
    expect(arrived.querySelector('[class*="animate-row-in"]')).not.toBeNull();
    const waiting = screen.getByText('Customer 2').closest('li')!;
    expect(waiting.querySelector('[class*="animate-row-in"]')).toBeNull();
    await waitFor(() =>
      expect(document.querySelectorAll('[class*="animate-row-in"]')).toHaveLength(0),
    );
  });

  it('realtime: a new message refreshes the list', async () => {
    const rows = [conversation(1)];
    const log = mockInbox(rows);
    const { realtime } = renderApp('/inbox');
    await renderedRows();
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    const before = log.lists.length;

    rows.unshift(conversation(0, { contact: { id: id(0x9999), name: 'Meera', phone: null } }));
    realtime.push('message.created', {
      workspaceId: WS_A,
      conversationId: rows[0]!.id,
      messageId: 'm1',
    });
    await waitFor(() => expect(log.lists.length).toBeGreaterThan(before));
    await waitFor(async () => expect((await renderedRows())[0]).toHaveTextContent('Meera'));
  });
});
