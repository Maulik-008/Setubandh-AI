import type { ConversationListItem, ThreadMessage } from '@setubandh/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  mockSession,
  mockWorkspaces,
  renderApp,
  WS_A,
} from '../../test/render';

// M1-21: the thread (real Chromium, MSW-mocked API).

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const CONVERSATION_ID = id(0xc1);
const CONVERSATION: ConversationListItem = {
  id: CONVERSATION_ID,
  status: 'open',
  channel: { id: id(0xe1), type: 'whatsapp', name: 'Kesari Threads' },
  contact: { id: id(0xd1), name: 'Meera Iyer', phone: '+919812345678' },
  assignee: null,
  lastMessagePreview: 'Thanks',
  lastActivityAt: '2026-12-19T09:00:00.000Z',
  unreadCount: 0,
};
// A 1×1 PNG, so <img> loads without a network.
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const media = (mime: string) => ({ id: 'x', mime, sha256: null });

let n = 0;
function message(
  content: ThreadMessage['content'],
  overrides: Partial<ThreadMessage> = {},
): ThreadMessage {
  n += 1;
  return {
    id: id(0x1000 + n),
    direction: 'in',
    senderType: 'contact',
    sender: null,
    content,
    status: null,
    error: null,
    sentAt: new Date(Date.UTC(2026, 11, 19, 8, 0) + n * 60_000).toISOString(),
    attachment: null,
    ...overrides,
  };
}
const ready = (mime: string, filename: string | null = null) => ({
  id: id(0xa000 + n + 1),
  status: 'ready' as const,
  mime,
  filename,
  sizeBytes: 100,
});

/** Every inbound type (FR-INBOX-11), then the team's replies with each status. */
function everyType(): ThreadMessage[] {
  n = 0;
  return [
    message({ type: 'text', text: 'Is the silk dupatta in stock?' }),
    message(
      { type: 'image', media: media('image/png'), caption: 'This one' },
      { attachment: ready('image/png') },
    ),
    message(
      { type: 'video', media: media('video/mp4'), caption: null },
      { attachment: { ...ready('video/mp4'), status: 'pending' } },
    ),
    message(
      { type: 'audio', media: media('audio/ogg'), voice: true },
      { attachment: ready('audio/ogg') },
    ),
    message(
      { type: 'document', media: media('application/pdf'), caption: null, filename: 'invoice.pdf' },
      { attachment: ready('application/pdf', 'invoice.pdf') },
    ),
    message(
      { type: 'sticker', media: media('image/webp'), animated: false },
      { attachment: { ...ready('image/webp'), status: 'failed' } },
    ),
    message({
      type: 'location',
      latitude: 19.07,
      longitude: 72.87,
      name: 'Bandra West',
      address: 'Hill Road',
    }),
    message({ type: 'contacts', contacts: [{ name: 'Ravi Mehta', phones: ['+919800011122'] }] }),
    message({ type: 'reaction', emoji: '🙏', reactedToExternalId: 'wamid.1' }),
    message({
      type: 'interactive_reply',
      kind: 'list',
      replyId: 'm',
      title: 'Size M',
      description: null,
    }),
    message({ type: 'button', text: 'Track order', payload: null }),
    message({ type: 'unsupported', originalType: 'poll' }),
    message(
      { type: 'text', text: 'Yes, maroon is in stock.' },
      {
        direction: 'out',
        senderType: 'agent',
        sender: { membershipId: id(0xf1), name: 'Ravi Kumar' },
        status: 'read',
      },
    ),
    message(
      { type: 'text', text: 'Your order left today.' },
      { direction: 'out', senderType: 'ai', status: 'delivered' },
    ),
    message(
      { type: 'text', text: 'Here is a code: FESTIVE10' },
      {
        direction: 'out',
        senderType: 'agent',
        sender: { membershipId: id(0xf1), name: 'Ravi Kumar' },
        status: 'failed',
        error: {
          code: '131047',
          text: 'More than 24 hours have passed since the customer replied.',
        },
      },
    ),
  ];
}

interface Log {
  threads: URLSearchParams[];
}

/** The API newest first, in pages of `limit`, with a numeric cursor. */
function mockThread(oldestFirst: ThreadMessage[]): Log {
  const log: Log = { threads: [] };
  worker.use(
    http.get('/v1/conversations', () =>
      HttpResponse.json({ data: [CONVERSATION], nextCursor: null }),
    ),
    http.get('/v1/conversations/counts', () =>
      HttpResponse.json({ all: 1, mine: 0, unassigned: 1, resolved: 0 }),
    ),
    http.post('/v1/conversations/:id/read', () => new HttpResponse(null, { status: 204 })),
    http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(CONVERSATION)),
    http.get(`/v1/conversations/${CONVERSATION_ID}/messages`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      log.threads.push(params);
      const newest = oldestFirst.toReversed();
      const start = Number(params.get('cursor') ?? 0);
      const end = start + Number(params.get('limit') ?? 50);
      return HttpResponse.json({
        data: newest.slice(start, end),
        nextCursor: end < newest.length ? String(end) : null,
      });
    }),
    http.get('/v1/attachments/:id', () =>
      HttpResponse.json({
        url: PIXEL,
        mime: 'image/png',
        kind: 'image',
        filename: null,
        sizeBytes: 1,
      }),
    ),
  );
  return log;
}

const thread = () => screen.findByRole('region', { name: 'Messages' });
const items = async () => within(await thread()).getAllByRole('listitem');

describe('the thread (M1-21)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('AC: every inbound type renders, oldest first, with who sent each message', async () => {
    mockThread(everyType());
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const region = await thread();
    expect(await screen.findByRole('heading', { level: 2, name: 'Meera Iyer' })).toBeVisible();
    await within(region).findByText('Is the silk dupatta in stock?');

    const view = within(region);
    // Media: the stored copy through a signed URL; pending and failed media say so.
    await waitFor(() => expect(view.getByRole('img', { name: 'This one' })).toBeVisible());
    expect(view.getByText('This media could not be downloaded.')).toBeVisible();
    await waitFor(() => expect(region.querySelector('audio')).not.toBeNull());
    expect(view.getByText('Voice note')).toBeVisible();
    expect(await view.findByRole('link', { name: 'invoice.pdf' })).toHaveAttribute('href', PIXEL);
    // Only the pending video is still waiting once the others have loaded.
    expect(view.getByRole('status', { name: 'Media is still downloading' })).toBeVisible();
    // Other types.
    expect(view.getByText('Bandra West')).toBeVisible();
    expect(view.getByRole('link', { name: 'Open in map' })).toHaveAttribute(
      'href',
      expect.stringContaining('mlat=19.07'),
    );
    expect(view.getByText('Ravi Mehta')).toBeVisible();
    expect(view.getByText('Reacted 🙏 to a message')).toBeVisible();
    expect(view.getByText('Picked from a list')).toBeVisible();
    expect(view.getByText('Tapped a quick reply')).toBeVisible();
    expect(view.getByText('Message type not supported, open WhatsApp')).toBeVisible();

    // Who sent it is never ambiguous (FR-INBOX-10).
    expect(view.getAllByText('From Meera Iyer:').length).toBe(12);
    expect(view.getAllByText('Ravi Kumar')).toHaveLength(2);
    expect(view.getByText('AI')).toBeVisible();

    // Order: a day divider, then the oldest message first.
    const list = await items();
    expect(list[0]!.textContent).toMatch(/Today|Yesterday|December/);
    expect(list[1]).toHaveTextContent('Is the silk dupatta in stock?');
    expect(list.at(-1)).toHaveTextContent('FESTIVE10');
  });

  it('shows delivery ticks as text too, and a failed send with its reason', async () => {
    mockThread(everyType());
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Yes, maroon is in stock.');
    expect(view.getByText('Read')).toHaveClass('sr-only');
    expect(view.getByText('Delivered')).toHaveClass('sr-only');
    expect(view.getByText('Failed')).toHaveClass('sr-only');
    expect(
      view.getByText('Not sent: More than 24 hours have passed since the customer replied.'),
    ).toBeVisible();
  });

  it('opens at the latest message and loads earlier pages on request', async () => {
    n = 0;
    const many = Array.from({ length: 120 }, (_, i) =>
      message({ type: 'text', text: `Line ${i}` }),
    );
    const log = mockThread(many);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const region = await thread();
    await within(region).findByText('Line 119');
    await waitFor(() =>
      expect(region.scrollHeight - region.scrollTop - region.clientHeight).toBeLessThan(4),
    );
    expect(within(region).queryByText('Line 0')).toBeNull();

    await userEvent.click(await findVisibleByRole('button', 'Load earlier messages'));
    await within(region).findByText('Line 69');
    await userEvent.click(await findVisibleByRole('button', 'Load earlier messages'));
    await within(region).findByText('Line 0');
    expect(log.threads.map((p) => p.get('cursor'))).toEqual([null, '50', '100']);
    expect(within(region).queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
  });

  it('AC (live ticks): a message.status event refetches the open thread', async () => {
    const messages = everyType();
    const log = mockThread(messages);
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Yes, maroon is in stock.');
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));

    const last = messages.at(-1)!;
    messages[messages.length - 1] = { ...last, status: 'read', error: null };
    const before = log.threads.length;
    realtime.push('message.status', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      messageId: last.id,
      status: 'read',
    });
    await waitFor(() => expect(log.threads.length).toBeGreaterThan(before));
    await waitFor(() => expect(view.queryByText(/^Not sent:/)).toBeNull());
    expect(view.getAllByText('Read')).toHaveLength(2);
  });

  it('a conversation the member cannot see says so, with the way back', async () => {
    mockThread([]);
    worker.use(
      http.get(`/v1/conversations/${CONVERSATION_ID}`, () =>
        apiError(404, 'NOT_FOUND', 'Not found.'),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'This conversation is not available' }),
    ).toBeVisible();
  });

  it('a thread that fails to load offers a retry', async () => {
    let fail = true;
    mockThread([message({ type: 'text', text: 'Back again' })]);
    worker.use(
      http.get(`/v1/conversations/${CONVERSATION_ID}/messages`, () =>
        fail ? apiError(500, 'INTERNAL', 'Something went wrong on our side.') : undefined,
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await screen.findByText('Something went wrong on our side.');
    fail = false;
    const retry = within(await screen.findByRole('region', { name: 'Conversation' }));
    await userEvent.click(retry.getByRole('button', { name: 'Try again' }));
    expect(await within(await thread()).findByText('Back again')).toBeVisible();
  });
});
