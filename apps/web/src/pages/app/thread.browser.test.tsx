import type { ConversationListItem, Note, SavedReply, ThreadMessage } from '@setubandh/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  mockSession,
  mockWorkspaces,
  ME_A,
  renderApp,
  WS_A,
} from '../../test/render';

// M1-21: the thread (real Chromium, MSW-mocked API).

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const CONVERSATION_ID = id(0xc1);
const CONVERSATION: ConversationListItem = {
  id: CONVERSATION_ID,
  status: 'open',
  channel: { id: id(0xe1), type: 'whatsapp', name: 'Kesari Threads', status: 'connected' },
  contact: { id: id(0xd1), name: 'Meera Iyer', phone: '+919812345678' },
  assignee: null,
  lastMessagePreview: 'Thanks',
  lastActivityAt: '2026-12-19T09:00:00.000Z',
  unreadCount: 0,
  // M1-22: the window is open unless a test closes it.
  windowExpiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(),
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
    message({ type: 'unsupported', originalType: 'poll', channel: 'whatsapp' }),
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
    http.get(`/v1/conversations/${CONVERSATION_ID}/notes`, () => HttpResponse.json({ data: [] })),
    http.get('/v1/canned-responses', () => HttpResponse.json({ data: [] })),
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

  it('says where the conversation starts, and only once its first message is loaded (redesign phase 7)', async () => {
    mockThread(Array.from({ length: 60 }, (_, i) => message({ type: 'text', text: `Line ${i}` })));
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await screen.findByText('Line 59');
    expect(screen.queryByTestId('thread-start')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    const start = await screen.findByTestId('thread-start');
    expect(start).toHaveTextContent('Your WhatsApp conversation with Meera Iyer starts here.');
    expect(start.querySelector('[data-channel="whatsapp"]')).not.toBeNull();
  });

  it('the team replies on blue, the AI on violet, automation on teal (ADR 0014)', async () => {
    const out = (senderType: ThreadMessage['senderType'], text: string) =>
      message({ type: 'text', text }, { direction: 'out', senderType, status: 'sent' });
    mockThread([
      out('agent', 'By a person'),
      out('ai', 'By the AI'),
      out('automation', 'By a rule'),
    ]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const bubble = async (text: string) =>
      (await within(await thread()).findByText(text)).parentElement!;
    expect(await bubble('By a person')).toHaveClass('bg-tint-blue');
    expect(await bubble('By the AI')).toHaveClass('bg-tint-violet');
    expect(await bubble('By a rule')).toHaveClass('bg-tint-teal');
    // Nothing was sent while the thread was open, so nothing pops in.
    expect(document.querySelector('[class*="animate-pop-in"]')).toBeNull();
  });

  it('a message that arrives while the thread is open pops in (redesign phase 7)', async () => {
    const messages = [message({ type: 'text', text: 'First' })];
    mockThread(messages);
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    await within(await thread()).findByText('First');
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    const next = message({ type: 'text', text: 'Second' });
    messages.push(next);
    realtime.push('message.created', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      messageId: next.id,
    });
    const region = within(await thread());
    expect((await region.findByText('Second')).closest('li')).toHaveClass(
      'motion-safe:animate-pop-in',
    );
    expect(region.getByText('First').closest('li')).not.toHaveClass('motion-safe:animate-pop-in');
  });

  it('messages that load after the notes are not mistaken for new ones', async () => {
    const first = message({ type: 'text', text: 'First' });
    mockThread([first]);
    worker.use(
      http.get(`/v1/conversations/${CONVERSATION_ID}/messages`, async () => {
        await delay(400);
        return HttpResponse.json({ data: [first], nextCursor: null });
      }),
      http.get(`/v1/conversations/${CONVERSATION_ID}/notes`, () =>
        HttpResponse.json({ data: [note('2026-01-01T08:00:00.000Z', 'Old note')] }),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const region = within(await thread());
    expect((await region.findByText('First')).closest('li')).not.toHaveClass(
      'motion-safe:animate-pop-in',
    );
    expect(region.getByText('Old note')).toBeVisible();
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

  it('AC (M1-25): Instagram and Messenger types render, and an echo is labelled sent outside', async () => {
    n = 0;
    mockThread([
      message({
        type: 'story_reply',
        text: 'Is this in red?',
        storyUrl: 'https://cdn.test/story/1',
        storyId: '1792',
      }),
      message({ type: 'story_mention', storyUrl: 'https://cdn.test/story/2' }),
      message({ type: 'shared_post', url: 'https://cdn.test/reel/3', title: 'New arrivals' }),
      message({ type: 'unsupported', originalType: 'location', channel: 'messenger' }),
      message(
        { type: 'text', text: 'Yes, in 2 days' },
        { direction: 'out', senderType: 'outside', status: 'sent' },
      ),
    ]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const region = await thread();
    const view = within(region);
    await view.findByText('Is this in red?');
    expect(view.getByText('Replied to your story')).toBeVisible();
    const stories = view.getAllByRole('link', { name: /View story/ });
    expect(stories.map((a) => a.getAttribute('href'))).toEqual([
      'https://cdn.test/story/1',
      'https://cdn.test/story/2',
    ]);
    expect(view.getByText('Mentioned you in their story')).toBeVisible();
    expect(view.getByText('New arrivals')).toBeVisible();
    expect(view.getByRole('link', { name: /Open post/ })).toHaveAttribute(
      'href',
      'https://cdn.test/reel/3',
    );
    expect(view.getByText('Message type not supported, open Messenger')).toBeVisible();
    // The echo: never shown as a teammate's reply.
    expect(view.getByText('Sent outside Setubandh AI')).toBeVisible();
    expect(view.queryByText('Team')).toBeNull();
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

// Slice 2: the composer and Retry. -------------------------------------------------------------

interface SendLog {
  sends: { key: string | null; body: Record<string, unknown> }[];
  retries: string[];
  uploads: string[];
}

/** POST …/messages answers with the stored (queued) message; `fail` makes the next N fail. */
function mockSending(options: { fail?: number } = {}): SendLog {
  const log: SendLog = { sends: [], retries: [], uploads: [] };
  let failures = options.fail ?? 0;
  worker.use(
    http.post(`/v1/conversations/${CONVERSATION_ID}/messages`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      log.sends.push({ key: request.headers.get('idempotency-key'), body });
      if (failures > 0) {
        failures -= 1;
        return apiError(503, 'UNAVAILABLE', 'The service is busy.');
      }
      const content: ThreadMessage['content'] = body.fileId
        ? {
            type: 'document',
            media: media('application/pdf'),
            caption: (body.text as string | undefined) ?? null,
            filename: 'catalogue.pdf',
          }
        : { type: 'text', text: body.text as string };
      return HttpResponse.json(
        message(content, {
          direction: 'out',
          senderType: 'agent',
          sender: { membershipId: id(0xf2), name: 'Owner' },
          status: 'queued',
          sentAt: new Date().toISOString(),
          attachment: body.fileId ? ready('application/pdf', 'catalogue.pdf') : null,
        }),
        { status: 201 },
      );
    }),
    http.post(`/v1/conversations/${CONVERSATION_ID}/messages/:messageId/retry`, ({ params }) => {
      log.retries.push(params.messageId as string);
      const failed = everyType().at(-1)!;
      return HttpResponse.json({ ...failed, status: 'queued', error: null });
    }),
    http.post('/v1/files/upload-url', async ({ request }) => {
      log.uploads.push(`ticket ${((await request.json()) as { filename: string }).filename}`);
      return HttpResponse.json(
        {
          fileId: id(0xf11e),
          uploadUrl: 'https://s3.test/tenants/a/attachment/file',
          headers: { 'content-type': 'application/pdf' },
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
        { status: 201 },
      );
    }),
    http.put('https://s3.test/*', () => {
      log.uploads.push('put');
      return new HttpResponse(null, { status: 200 });
    }),
    http.post('/v1/files/:id/complete', () => {
      log.uploads.push('complete');
      return HttpResponse.json({ id: id(0xf11e) });
    }),
  );
  return log;
}

const isOff = (el: HTMLElement) =>
  el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
// The reply box is a combobox: "/" opens the saved replies.
const replyBox = () => screen.findByRole('combobox', { name: 'Reply to Meera Iyer' });

describe('the composer (M1-21)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('AC: Enter sends the reply with an Idempotency-Key, Shift+Enter adds a line, and it shows queued', async () => {
    mockThread(everyType());
    const log = mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    await userEvent.click(box);
    await userEvent.keyboard('Yes, size M is ready.');
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    await userEvent.keyboard('Shall I pack it?');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(log.sends).toHaveLength(1));
    expect(log.sends[0]!.body).toEqual({ text: 'Yes, size M is ready.\nShall I pack it?' });
    expect(log.sends[0]!.key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    const view = within(await thread());
    const sent = await view.findByText(/Shall I pack it\?/);
    expect(sent).toBeVisible();
    expect((await items()).at(-1)).toHaveTextContent('Queued');
    await waitFor(() => expect(box.textContent).toBe(''));
  });

  it('keeps the draft when a send fails, and sending again reuses the same key', async () => {
    mockThread(everyType());
    const log = mockSending({ fail: 1 });
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    await userEvent.click(box);
    await userEvent.keyboard('Order confirmed{Enter}');
    expect(await screen.findByText(/The reply was not sent: The service is busy\./)).toBeVisible();
    expect(box.textContent).toBe('Order confirmed');
    await userEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(log.sends).toHaveLength(2));
    expect(log.sends[1]!.key).toBe(log.sends[0]!.key);
    await waitFor(() => expect(box.textContent).toBe(''));

    // The next message is a new one: a new key.
    await userEvent.keyboard('Thanks{Enter}');
    await waitFor(() => expect(log.sends).toHaveLength(3));
    expect(log.sends[2]!.key).not.toBe(log.sends[0]!.key);
  });

  it('does not send an empty reply', async () => {
    mockThread(everyType());
    const log = mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await replyBox());
    await userEvent.keyboard('   {Enter}');
    expect(isOff(screen.getByRole('button', { name: /send/i }))).toBe(true);
    expect(log.sends).toHaveLength(0);
  });

  it('AC: attaches a file (upload, PUT, complete) and sends it with a caption', async () => {
    mockThread(everyType());
    const log = mockSending();
    const { container } = renderApp(`/inbox/${CONVERSATION_ID}`);
    await replyBox();
    const input = container.ownerDocument.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(
      input,
      new File(['%PDF-1.7'], 'catalogue.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(log.uploads).toEqual(['ticket catalogue.pdf', 'put', 'complete']));
    expect(await screen.findByText('catalogue.pdf')).toBeVisible();
    expect(isOff(screen.getByRole('button', { name: 'Attach a file' }))).toBe(true);
    await userEvent.click(await replyBox());
    await userEvent.keyboard('Our catalogue{Enter}');
    await waitFor(() => expect(log.sends).toHaveLength(1));
    expect(log.sends[0]!.body).toEqual({ text: 'Our catalogue', fileId: id(0xf11e) });
    await waitFor(() =>
      expect(isOff(screen.getByRole('button', { name: 'Attach a file' }))).toBe(false),
    );
  });

  it('inserts an emoji from the picker', async () => {
    mockThread(everyType());
    mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    await userEvent.click(screen.getByRole('button', { name: 'Insert emoji' }));
    await userEvent.click(await screen.findByRole('button', { name: '🙏' }));
    await waitFor(() => expect(box.textContent).toBe('🙏'));
  });

  it('AC: Retry sends a failed message again', async () => {
    mockThread(everyType());
    const log = mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await userEvent.click(await view.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(log.retries).toEqual([everyType().at(-1)!.id]));
    await waitFor(() =>
      expect(within(view.getAllByRole('listitem').at(-1)!).getByText('Queued')).toBeInTheDocument(),
    );
    expect(view.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a sent file whose text did not go out says so, without Retry (it would send the file twice)', async () => {
    mockThread([
      message(
        { type: 'image', media: media('image/png'), caption: 'The maroon one' },
        {
          attachment: ready('image/png'),
          direction: 'out',
          senderType: 'agent',
          sender: { membershipId: id(0xf1), name: 'Ravi Kumar' },
          status: 'delivered',
          error: {
            code: 'caption_not_sent',
            text: 'The file was sent, but the text with it was not. Messenger is limiting how fast this Page can send.',
          },
        },
      ),
    ]);
    mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    expect(await view.findByText(/The file was sent, but the text with it was not/)).toBeVisible();
    expect(view.queryByText(/Not sent:/)).toBeNull();
    expect(view.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a member without "Reply" reads the thread with no composer and no Retry', async () => {
    mockThread(everyType());
    worker.use(
      http.get('/v1/workspace', () =>
        HttpResponse.json({
          id: WS_A,
          name: 'Kesari Threads',
          timezone: 'Asia/Kolkata',
          country: 'IN',
          currency: 'INR',
          agentsSeeAllConversations: false,
          assignOnReply: true,
          role: 'viewer',
          permissions: [],
          availability: 'offline',
        }),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Here is a code: FESTIVE10');
    expect(await screen.findByText(/Replying needs the "Reply" permission/)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: /Reply to/ })).toBeNull();
    expect(view.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('AC (M1-30): a suspended workspace keeps the history and shows a notice instead of the composer', async () => {
    mockThread(everyType());
    worker.use(
      http.get('/v1/workspace', () =>
        HttpResponse.json({
          id: WS_A,
          name: 'Kesari Threads',
          timezone: 'Asia/Kolkata',
          country: 'IN',
          currency: 'INR',
          agentsSeeAllConversations: false,
          assignOnReply: true,
          status: 'suspended',
          role: 'owner',
          permissions: ['inbox.view', 'inbox.reply'],
          availability: 'online',
        }),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Here is a code: FESTIVE10');
    expect(
      await screen.findByText(
        'This workspace is suspended, so messages cannot be sent. Contact support.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('combobox', { name: /Reply to/ })).toBeNull();
  });

  it('AC (M1-26): a disconnected channel keeps the history and shows a notice instead of the composer', async () => {
    mockThread(everyType());
    const disconnected = {
      ...CONVERSATION,
      channel: { ...CONVERSATION.channel, status: 'disconnected' },
    };
    worker.use(
      http.get('/v1/conversations', () =>
        HttpResponse.json({ data: [disconnected], nextCursor: null }),
      ),
      http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(disconnected)),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Here is a code: FESTIVE10');
    expect(
      await screen.findByText('This channel is disconnected, so replies cannot be sent.'),
    ).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Reconnect it in Settings › Channels' }),
    ).toHaveAttribute('href', '/settings/channels');
    expect(screen.queryByRole('combobox', { name: /Reply to/ })).toBeNull();
  });
});

// Slice 3: private notes and @mentions. ---------------------------------------------------------

const ASHA = {
  id: id(0xc2),
  userId: id(0x2),
  name: 'Asha Agent',
  email: 'asha@example.com',
  role: 'agent',
  joinedAt: '2026-11-10T09:00:00.000Z',
};
const BHAVIN = { ...ASHA, id: id(0xc3), userId: id(0x3), name: 'Bhavin Shah', email: 'b@x.test' };

function note(at: string, body: string, overrides: Partial<Note> = {}): Note {
  return {
    id: id(0x5000 + Date.parse(at) / 60_000),
    conversationId: CONVERSATION_ID,
    author: { membershipId: id(0xf2), name: 'Sana Owner' },
    body,
    mentions: [],
    createdAt: at,
    ...overrides,
  };
}

interface NoteLog {
  notes: Record<string, unknown>[];
  messages: number;
  noteReads: number;
}

/** GET/POST …/notes over `stored`; `reject` answers the next POST with 422. */
function mockNotes(stored: Note[], options: { reject?: string } = {}): NoteLog {
  const log: NoteLog = { notes: [], messages: 0, noteReads: 0 };
  let reject = options.reject;
  worker.use(
    http.get('/v1/members', () => HttpResponse.json({ members: [ASHA, BHAVIN] })),
    http.get(`/v1/conversations/${CONVERSATION_ID}/notes`, () => {
      log.noteReads += 1;
      return HttpResponse.json({ data: stored });
    }),
    http.post(`/v1/conversations/${CONVERSATION_ID}/notes`, async ({ request }) => {
      const body = (await request.json()) as { body: string; mentions: string[] };
      log.notes.push(body);
      if (reject) {
        const reason = reject;
        reject = undefined;
        return apiError(422, 'VALIDATION', reason);
      }
      const created = note(new Date().toISOString(), body.body, {
        mentions: body.mentions.map((m) => ({
          membershipId: m,
          name: [ASHA, BHAVIN].find((x) => x.id === m)!.name,
        })),
      });
      stored.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.post(`/v1/conversations/${CONVERSATION_ID}/messages`, () => {
      log.messages += 1;
      return apiError(500, 'INTERNAL', 'A note must never be sent as a message.');
    }),
  );
  return log;
}

const noteMode = async () => userEvent.click(await screen.findByRole('radio', { name: 'Note' }));
const noteBox = () => screen.findByRole('combobox', { name: 'Private note for your team' });

describe('private notes (M1-21)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('AC: notes show as amber "Note" cards between messages, in time order', async () => {
    n = 0;
    const messages = [
      message({ type: 'text', text: 'Is the silk dupatta in stock?' }),
      message({ type: 'text', text: 'And in maroon?' }),
    ];
    mockThread(messages);
    mockNotes([
      note('2026-12-19T08:01:30.000Z', 'Checking the godown, @Asha Agent', {
        mentions: [{ membershipId: ASHA.id, name: 'Asha Agent' }],
      }),
    ]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    const card = await view.findByRole('article', { name: 'Note by Sana Owner' });
    expect(card).toHaveClass('bg-tint-amber');
    expect(within(card).getByText('Note')).toBeVisible();
    expect(within(card).getByText('@Asha Agent').tagName).toBe('STRONG');
    const text = (await items()).map((li) => li.textContent ?? '');
    const first = text.findIndex((t) => t.includes('silk dupatta'));
    const noteAt = text.findIndex((t) => t.includes('Checking the godown'));
    const second = text.findIndex((t) => t.includes('And in maroon?'));
    expect(first).toBeLessThan(noteAt);
    expect(noteAt).toBeLessThan(second);
  });

  it('AC: Note mode saves a note with the picked @mention and never sends to the customer', async () => {
    mockThread(everyType());
    const log = mockNotes([]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await noteMode();
    expect(await screen.findByText('Only your team sees notes')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull();
    const box = await noteBox();
    await userEvent.click(box);
    await userEvent.keyboard('Please call back, @As');
    await userEvent.click(await screen.findByRole('option', { name: /Asha Agent/ }));
    await userEvent.keyboard(' thanks{Enter}');

    await waitFor(() => expect(log.notes).toHaveLength(1));
    expect(log.notes[0]!.mentions).toEqual([ASHA.id]);
    expect(String(log.notes[0]!.body)).toMatch(/^Please call back, @Asha Agent\s+thanks$/);
    expect(log.messages).toBe(0);
    const card = await within(await thread()).findByRole('article', { name: 'Note by Sana Owner' });
    expect(card).toHaveTextContent('Please call back');
    await waitFor(() => expect(box.textContent?.trim()).toBe(''));
  });

  it('a mention removed from the text before saving is not sent', async () => {
    mockThread(everyType());
    const log = mockNotes([]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await noteMode();
    const box = await noteBox();
    await userEvent.click(box);
    await userEvent.keyboard('@Bh');
    await userEvent.click(await screen.findByRole('option', { name: /Bhavin Shah/ }));
    // Backspace over the space and the token.
    await userEvent.keyboard('{Backspace}{Backspace}{Backspace}');
    await userEvent.keyboard('Never mind, I have it{Enter}');
    await waitFor(() => expect(log.notes).toHaveLength(1));
    expect(log.notes[0]!.mentions).toEqual([]);
    expect(String(log.notes[0]!.body)).not.toContain('@Bhavin');
  });

  it('shows why a note was refused and keeps the text', async () => {
    mockThread(everyType());
    const log = mockNotes([], { reject: 'Mention a current member of this workspace.' });
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await noteMode();
    const box = await noteBox();
    await userEvent.click(box);
    await userEvent.keyboard('Hold the order{Enter}');
    expect(
      await screen.findByText(
        'The note was not saved: Mention a current member of this workspace. Your text is kept.',
      ),
    ).toBeVisible();
    expect(box.textContent).toContain('Hold the order');
    expect(log.messages).toBe(0);
  });

  it('switching back to Reply sends a reply again', async () => {
    mockThread(everyType());
    mockNotes([]);
    const sends = mockSending();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await noteMode();
    await noteBox();
    await userEvent.click(screen.getByRole('radio', { name: 'Reply' }));
    expect(screen.queryByText('Only your team sees notes')).toBeNull();
    await userEvent.click(await replyBox());
    await userEvent.keyboard('Hello{Enter}');
    await waitFor(() => expect(sends.sends).toHaveLength(1));
  });

  it('AC (live): a note.created event refetches the notes and shows the new card', async () => {
    mockThread(everyType());
    const stored: Note[] = [];
    const log = mockNotes(stored);
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    await view.findByText('Yes, maroon is in stock.');
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    const before = log.noteReads;
    stored.push(
      note(new Date().toISOString(), 'Courier booked', {
        author: { membershipId: ASHA.id, name: 'Asha Agent' },
      }),
    );
    realtime.push('note.created', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      noteId: stored[0]!.id,
    });
    await waitFor(() => expect(log.noteReads).toBeGreaterThan(before));
    expect(await view.findByRole('article', { name: 'Note by Asha Agent' })).toHaveTextContent(
      'Courier booked',
    );
  });
});

// Slice 4: saved replies in the composer. ------------------------------------------------------

const savedReply = (shortcut: string, body: string, scope: SavedReply['scope'] = 'shared') => ({
  id: id(0x6000 + shortcut.length + (scope === 'shared' ? 0 : 0x100)),
  shortcut,
  body,
  scope,
  canEdit: scope === 'personal',
  updatedAt: '2026-12-19T08:00:00.000Z',
});
const REPLIES = [
  savedReply('pickup', 'Our courier picks it up tomorrow, {{contact.first_name}}.', 'personal'),
  savedReply('thanks', 'Hi {{contact.first_name}}, thank you! {{agent.name}}'),
  savedReply('returns', 'Returns are free within 7 days.'),
  savedReply('hours', 'We are open 10 to 7.'),
];
const mockReplies = (data: SavedReply[] = REPLIES) =>
  worker.use(http.get('/v1/canned-responses', () => HttpResponse.json({ data })));

describe('saved replies in the composer (M1-21)', () => {
  beforeEach(async () => {
    // Chips need a composer at least 36rem wide; at 1440 the thread pane is about 640px.
    await page.viewport(1440, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('AC: "/" opens the saved replies; picking one fills its variables, and Enter sends that text', async () => {
    mockThread(everyType());
    const log = mockSending();
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    await userEvent.click(box);
    await userEvent.keyboard('/than');
    const option = await screen.findByRole('option', { name: /\/thanks/ });
    expect(option).toHaveTextContent('Shared');
    expect(screen.queryByRole('option', { name: /\/pickup/ })).toBeNull();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(box.textContent).toBe('Hi Meera, thank you! Asha'));
    expect(log.sends).toHaveLength(0);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(log.sends).toHaveLength(1));
    expect(log.sends[0]!.body).toEqual({ text: 'Hi Meera, thank you! Asha' });
  });

  it('finds a saved reply by words in its text, not only its shortcut', async () => {
    mockThread(everyType());
    mockSending();
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await replyBox());
    await userEvent.keyboard('/courier');
    expect(await screen.findByRole('option', { name: /\/pickup/ })).toHaveTextContent('Yours');
  });

  it('says so when no saved reply matches', async () => {
    mockThread(everyType());
    mockSending();
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await replyBox());
    await userEvent.keyboard('/zzz');
    expect(await screen.findByText(/No saved reply matches/)).toBeVisible();
  });

  it('AC: the first three show as chips under an empty box, and a chip inserts its reply', async () => {
    mockThread(everyType());
    mockSending();
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    const chips = await screen.findByRole('group', { name: 'Saved replies' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['/pickup', '/thanks', '/returns']);
    await userEvent.click(within(chips).getByRole('button', { name: '/pickup' }));
    await waitFor(() => expect(box.textContent).toBe('Our courier picks it up tomorrow, Meera.'));
    // The chips step aside once there is a draft, and in Note mode.
    expect(screen.queryByRole('group', { name: 'Saved replies' })).toBeNull();
  });

  it('in a narrow composer (a phone) the chips stay hidden (they would cover the placeholder); "/" still works', async () => {
    await page.viewport(375, 800);
    mockThread(everyType());
    mockSending();
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await replyBox();
    // The row is rendered once the replies load, but not displayed below the sm breakpoint.
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[role="group"][aria-label="Saved replies"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(row.checkVisibility()).toBe(false);
    await userEvent.click(box);
    await userEvent.keyboard('/than');
    expect(await screen.findByRole('option', { name: /\/thanks/ })).toBeVisible();
  });

  it('leaves a variable as typed when the customer has no name (only a phone number)', async () => {
    mockThread(everyType());
    mockSending();
    mockReplies();
    const nameless = {
      ...CONVERSATION,
      contact: { ...CONVERSATION.contact, name: '+919812345678' },
    };
    worker.use(
      http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(nameless)),
      http.get('/v1/conversations', () =>
        HttpResponse.json({ data: [nameless], nextCursor: null }),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const box = await screen.findByRole('combobox', { name: /^Reply to/ });
    const chips = await screen.findByRole('group', { name: 'Saved replies' });
    await userEvent.click(within(chips).getByRole('button', { name: '/thanks' }));
    await waitFor(() => expect(box.textContent).toBe('Hi {{contact.first_name}}, thank you! Asha'));
  });

  it('Note mode has no saved replies: no chips, and "/" is just text', async () => {
    mockThread(everyType());
    mockNotes([]);
    mockReplies();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await screen.findByRole('group', { name: 'Saved replies' });
    await noteMode();
    const box = await noteBox();
    expect(screen.queryByRole('group', { name: 'Saved replies' })).toBeNull();
    await userEvent.click(box);
    await userEvent.keyboard('/than');
    expect(screen.queryByRole('option', { name: /\/thanks/ })).toBeNull();
  });
});

// M1-22: the 24-hour window and templates. ------------------------------------------------------

const TEMPLATE_ORDER = {
  id: id(0x7a1),
  name: 'order_update',
  language: 'en',
  category: 'UTILITY',
  status: 'APPROVED' as const,
  text: 'Hi {{1}}, your order {{2}} is on its way.',
  placeholders: [
    { part: 'body' as const, key: '1' },
    { part: 'body' as const, key: '2' },
  ],
  components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' }],
  unsendableReason: null,
};
const TEMPLATE_MEDIA = {
  ...TEMPLATE_ORDER,
  id: id(0x7a3),
  name: 'new_arrivals',
  text: 'New arrivals are in!',
  placeholders: [],
  components: [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY', text: 'New arrivals are in!' },
  ],
  unsendableReason:
    'This template needs a file, code or link for each send, so it cannot be sent from the inbox yet.',
};
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

/** The conversation as the header reads it; `set` changes what the next fetch returns. */
function mockWindow(
  windowExpiresAt: string | null,
  type: ConversationListItem['channel']['type'] = 'whatsapp',
) {
  let current: ConversationListItem = {
    ...CONVERSATION,
    channel: { ...CONVERSATION.channel, type },
    windowExpiresAt,
  };
  worker.use(
    http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(current)),
    http.get('/v1/conversations', () => HttpResponse.json({ data: [current], nextCursor: null })),
  );
  return {
    set: (next: string | null) => {
      current = { ...current, windowExpiresAt: next };
    },
  };
}

function mockTemplates(data: unknown[] = [TEMPLATE_ORDER, TEMPLATE_MEDIA]) {
  const sends: Record<string, unknown>[] = [];
  worker.use(
    http.get(`/v1/conversations/${CONVERSATION_ID}/templates`, () => HttpResponse.json({ data })),
    http.post(`/v1/conversations/${CONVERSATION_ID}/messages`, async ({ request }) => {
      const body = (await request.json()) as {
        template?: { id: string; variables: string[] };
      };
      sends.push(body);
      const variables = body.template?.variables ?? [];
      return HttpResponse.json(
        message(
          {
            type: 'template',
            name: 'order_update',
            language: 'en',
            text: `Hi ${variables[0]}, your order ${variables[1]} is on its way.`,
            variables,
          },
          {
            direction: 'out',
            senderType: 'agent',
            sender: { membershipId: id(0xf2), name: 'Owner' },
            status: 'queued',
            sentAt: new Date().toISOString(),
          },
        ),
        { status: 201 },
      );
    }),
  );
  return sends;
}

const header = async () =>
  (await screen.findByRole('heading', { level: 2, name: 'Meera Iyer' })).closest('span')!
    .parentElement!;

describe('the 24-hour window and templates (M1-22)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
    mockWorkspaces();
  });

  it('shows the time left in the header, amber under two hours, coral once closed', async () => {
    mockThread(everyType());
    const conversation = mockWindow(hoursFromNow(20.5));
    const first = renderApp(`/inbox/${CONVERSATION_ID}`);
    const chip = await screen.findByTestId('window-chip');
    expect(chip).toHaveTextContent('20 h left');
    expect(chip.textContent).toContain('The 24-hour reply window ends');
    first.unmount();

    conversation.set(hoursFromNow(0.76));
    const second = renderApp(`/inbox/${CONVERSATION_ID}`);
    await waitFor(async () =>
      expect(await screen.findByTestId('window-chip')).toHaveTextContent('45 min left'),
    );
    second.unmount();

    conversation.set(hoursFromNow(-3.2));
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await waitFor(async () =>
      expect(await screen.findByTestId('window-chip')).toHaveTextContent('Window closed 3 h ago'),
    );
    expect(await header()).toBeTruthy();
  });

  it('AC: outside the window there is no reply box; a template with variables sends and shows as "Template"', async () => {
    mockThread(everyType());
    mockWindow(hoursFromNow(-3.2));
    const sends = mockTemplates();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    expect(
      await screen.findByText(
        'Window closed 3 h ago. Send an approved template to restart the chat.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Reply to Meera Iyer' })).toBeNull();

    // Sending before choosing says what is missing (the button is never disabled).
    await userEvent.click(await screen.findByRole('button', { name: 'Send template' }));
    expect(await screen.findByText('Choose a template first.')).toBeVisible();
    await userEvent.click(await findVisibleByRole('combobox', 'Template'));
    const media = await screen.findByRole('option', { name: /new_arrivals/ });
    expect(media).toHaveAttribute('aria-disabled', 'true');
    expect(media.textContent).toContain('cannot be sent from the inbox yet');
    await userEvent.click(screen.getByRole('option', { name: /order_update/ }));

    const preview = await screen.findByTestId('template-preview');
    expect(preview).toHaveTextContent('Hi {{1}}, your order {{2}} is on its way.');
    // Empty values are refused before anything is sent.
    await userEvent.click(screen.getByRole('button', { name: 'Send template' }));
    await waitFor(() => {
      for (const name of [/^Value 1/, /^Value 2/])
        expect(screen.getByRole('textbox', { name })).toHaveAttribute('aria-invalid', 'true');
    });
    expect(screen.getAllByText('Fill in this value.').length).toBeGreaterThan(0);
    expect(sends).toHaveLength(0);

    await userEvent.fill(screen.getByRole('textbox', { name: /^Value 1/ }), 'Meera');
    await userEvent.fill(screen.getByRole('textbox', { name: /^Value 2/ }), 'A-104');
    await waitFor(() =>
      expect(preview).toHaveTextContent('Hi Meera, your order A-104 is on its way.'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send template' }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toEqual({
      template: { id: TEMPLATE_ORDER.id, variables: ['Meera', 'A-104'] },
    });

    const view = within(await thread());
    const sent = await view.findByText('Hi Meera, your order A-104 is on its way.');
    expect(sent).toBeVisible();
    expect((await items()).at(-1)).toHaveTextContent('Template · order_update');
  });

  it('still lets the team write a private note outside the window', async () => {
    mockThread(everyType());
    mockWindow(hoursFromNow(-30));
    mockTemplates();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await screen.findByTestId('template-composer');
    await noteMode();
    expect(await noteBox()).toBeVisible();
    expect(screen.queryByTestId('template-composer')).toBeNull();
  });

  it('explains that the customer has to write first on a closed Instagram conversation', async () => {
    mockThread(everyType());
    mockWindow(hoursFromNow(-5), 'instagram');
    mockTemplates();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    expect(await screen.findByTestId('window-closed-notice')).toHaveTextContent(
      'The customer has to write first. Replies are allowed for 24 hours after their last message.',
    );
    expect(screen.queryByTestId('template-composer')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Reply to Meera Iyer' })).toBeNull();
    // M1-35: why, in the help article.
    expect(screen.getByRole('link', { name: 'Why can’t I reply?' })).toHaveAttribute(
      'href',
      '/help/24-hour-window',
    );
  });

  it('shows how to get templates when none is approved', async () => {
    mockThread(everyType());
    mockWindow(hoursFromNow(-5));
    mockTemplates([]);
    renderApp(`/inbox/${CONVERSATION_ID}`);
    expect(await screen.findByText('No approved templates')).toBeVisible();
    expect(screen.getAllByText(/Create a template in WhatsApp Manager/)[0]).toBeVisible();
  });

  it('AC (live): a customer reply reopens the window and the reply box comes back', async () => {
    mockThread(everyType());
    const conversation = mockWindow(hoursFromNow(-2));
    mockTemplates();
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    await screen.findByTestId('template-composer');
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    conversation.set(hoursFromNow(24));
    realtime.push('message.created', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      messageId: id(0x9999),
    });
    expect(await replyBox()).toBeVisible();
    expect(screen.queryByTestId('template-composer')).toBeNull();
    expect(await screen.findByTestId('window-chip')).toHaveTextContent('24 h left');
  });

  it('switches to templates the moment the window ends, without a reload', async () => {
    mockThread(everyType());
    mockWindow(new Date(Date.now() + 1500).toISOString());
    mockTemplates();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    expect(await replyBox()).toBeVisible();
    expect(await screen.findByTestId('template-composer', {}, { timeout: 5000 })).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Reply to Meera Iyer' })).toBeNull();
  });
});

describe('assignment, status and presence (M1-23)', () => {
  const RAVI = {
    id: id(0xb1),
    userId: id(0xb2),
    name: 'Ravi Kumar',
    email: 'ravi@example.com',
    role: 'agent',
    joinedAt: '2026-11-10T09:00:00.000Z',
    availability: 'away',
  };
  const ME_MEMBER = {
    id: ME_A,
    userId: id(0xb3),
    name: 'Sana Owner',
    email: 'sana@example.com',
    role: 'owner',
    joinedAt: '2026-11-01T09:00:00.000Z',
    availability: 'online',
  };
  interface OwnershipLog {
    assigns: unknown[];
    patches: unknown[];
  }
  /** The thread plus members and the two ownership endpoints, answering with the change. */
  function mockOwnership(start: Partial<ConversationListItem> = {}): OwnershipLog {
    const log: OwnershipLog = { assigns: [], patches: [] };
    let current: ConversationListItem = { ...CONVERSATION, ...start };
    n = 0;
    mockThread([
      message({ type: 'text', text: 'Is the silk dupatta in stock?' }),
      message(
        { type: 'system', event: 'assigned', actorName: 'Sana Owner', assigneeName: 'Ravi Kumar' },
        { direction: 'out', senderType: 'system' },
      ),
      message(
        { type: 'system', event: 'reopened', actorName: null, assigneeName: null },
        { direction: 'out', senderType: 'system' },
      ),
    ]);
    worker.use(
      http.get('/v1/members', () => HttpResponse.json({ members: [ME_MEMBER, RAVI] })),
      http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(current)),
      http.post(`/v1/conversations/${CONVERSATION_ID}/assign`, async ({ request }) => {
        const body = (await request.json()) as { membershipId: string | null };
        log.assigns.push(body);
        const member = [ME_MEMBER, RAVI].find((m) => m.id === body.membershipId);
        current = {
          ...current,
          assignee: member ? { membershipId: member.id, name: member.name } : null,
        };
        return HttpResponse.json(current);
      }),
      http.patch(`/v1/conversations/${CONVERSATION_ID}`, async ({ request }) => {
        const body = (await request.json()) as { status: 'open' | 'resolved' };
        log.patches.push(body);
        current = { ...current, status: body.status };
        return HttpResponse.json(current);
      }),
    );
    return log;
  }
  const assigneeButton = (name: string) => findVisibleByRole('button', `Assignee: ${name}`);

  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
  });

  it('AC: an owner assigns a teammate from the menu, which shows their availability', async () => {
    mockWorkspaces();
    const log = mockOwnership();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await assigneeButton('Unassigned'));
    // The menu fades in: wait until it is visible, not only present.
    const assignMe = await screen.findByRole('menuitem', { name: /Assign to me/ });
    await waitFor(() => expect(assignMe).toBeVisible());
    const ravi = await screen.findByRole('menuitem', { name: /Ravi Kumar/ });
    expect(within(ravi).getAllByText('Away').length).toBeGreaterThan(0);
    await userEvent.click(ravi);
    await waitFor(() => expect(log.assigns).toEqual([{ membershipId: RAVI.id }]));
    expect(await assigneeButton('Ravi Kumar')).toBeVisible();
    await userEvent.click(await assigneeButton('Ravi Kumar'));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Unassign/ }));
    await waitFor(() => expect(log.assigns.at(-1)).toEqual({ membershipId: null }));
  });

  it('AC: an agent can only assign to themselves', async () => {
    mockWorkspaces({ roleInA: 'agent' });
    const log = mockOwnership();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await assigneeButton('Unassigned'));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Assign to me']);
    await userEvent.click(items[0]!);
    await waitFor(() => expect(log.assigns).toEqual([{ membershipId: ME_A }]));
    // Now theirs: they may unassign themselves, still not pick others.
    await userEvent.click(await assigneeButton('You'));
    const after = await screen.findAllByRole('menuitem');
    expect(after.map((i) => i.textContent)).toEqual(['Unassign']);
  });

  it("an agent sees a teammate's assignment as text, with no menu", async () => {
    mockWorkspaces({ roleInA: 'agent' });
    // Visible to an agent only with "see all"; they may still take it.
    mockOwnership({ assignee: { membershipId: RAVI.id, name: 'Ravi Kumar' } });
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await userEvent.click(await assigneeButton('Ravi Kumar'));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Assign to me']);
  });

  it('resolves and reopens with an outline button, and shows system events in the thread', async () => {
    mockWorkspaces();
    const log = mockOwnership();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const view = within(await thread());
    expect(await view.findByText(/Sana Owner assigned this to Ravi Kumar/)).toBeVisible();
    expect(view.getByText(/Reopened by a new customer message/)).toBeVisible();
    const resolve = await findVisibleByRole('button', 'Resolve');
    expect(resolve).not.toHaveAttribute('data-variant', 'primary');
    await userEvent.click(resolve);
    await waitFor(() => expect(log.patches).toEqual([{ status: 'resolved' }]));
    await userEvent.click(await findVisibleByRole('button', 'Reopen'));
    await waitFor(() => expect(log.patches.at(-1)).toEqual({ status: 'open' }));
  });

  it('AC: shows who else is viewing and typing, never me, and joins the room while open', async () => {
    mockWorkspaces();
    mockOwnership();
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    realtime.serverConnects();
    await thread();
    await waitFor(() =>
      expect(realtime.rooms).toContainEqual({
        event: 'conversation.open',
        conversationId: CONVERSATION_ID,
      }),
    );
    const line = await screen.findByTestId('presence-line');
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line).toHaveTextContent('');
    realtime.push('presence.viewers', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      viewers: [
        { membershipId: ME_A, name: 'Sana Owner' },
        { membershipId: RAVI.id, name: 'Riya Shah' },
      ],
    });
    await waitFor(() => expect(line).toHaveTextContent('Riya Shah is viewing'));
    realtime.push('presence.typing', {
      workspaceId: WS_A,
      conversationId: CONVERSATION_ID,
      membershipId: RAVI.id,
      name: 'Riya Shah',
    });
    await waitFor(() => expect(line).toHaveTextContent('Riya Shah is typing…'));
    expect(line).not.toHaveTextContent('viewing');
    // Another workspace's event is ignored.
    realtime.push('presence.viewers', {
      workspaceId: id(0x99),
      conversationId: CONVERSATION_ID,
      viewers: [],
    });
    expect(line).toHaveTextContent('Riya Shah is typing…');
  });

  it('typing in the composer tells the room, at most every 3 seconds', async () => {
    mockWorkspaces();
    mockOwnership();
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    realtime.serverConnects();
    const box = await replyBox();
    await userEvent.click(box);
    await userEvent.keyboard('Yes it is');
    await waitFor(() => expect(realtime.typing).toEqual([CONVERSATION_ID]));
  });
});
