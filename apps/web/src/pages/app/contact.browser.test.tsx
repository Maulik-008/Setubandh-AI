import type { ContactResponse, ConversationListItem } from '@setubandh/shared';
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

// M1-27: the contact panel (real Chromium, MSW-mocked API).

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const CONVERSATION_ID = id(0xc1);
const EARLIER_ID = id(0xc2);
const CONTACT_ID = id(0xd1);

interface Store {
  name: string;
  tags: string[];
  patches: unknown[];
  contactGets: number;
  recovered: boolean;
}

function mockInbox(options: { contactStatus?: number } = {}): Store {
  const store: Store = {
    name: 'Meera Iyer',
    tags: ['VIP'],
    patches: [],
    contactGets: 0,
    recovered: false,
  };
  const conversation = (): ConversationListItem => ({
    id: CONVERSATION_ID,
    status: 'open',
    channel: { id: id(0xe1), type: 'whatsapp', name: 'Kesari Threads', status: 'connected' },
    contact: { id: CONTACT_ID, name: store.name, phone: '+919812345678' },
    assignee: null,
    lastMessagePreview: 'Is the silk dupatta in stock?',
    lastActivityAt: '2026-12-19T09:00:00.000Z',
    unreadCount: 0,
    windowExpiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(),
  });
  const contact = (): ContactResponse => ({
    id: CONTACT_ID,
    name: store.name,
    phone: '+919812345678',
    tags: store.tags,
    firstSeenAt: '2026-11-02T10:00:00.000Z',
    identities: [
      { channelType: 'whatsapp', channelName: 'Kesari Threads', value: '+919812345678' },
      { channelType: 'instagram', channelName: '@kesari.threads', value: '@meera.styles' },
      { channelType: 'messenger', channelName: 'Kesari Page', value: null },
    ],
    conversations: [
      {
        id: CONVERSATION_ID,
        status: 'open',
        channel: { id: id(0xe1), type: 'whatsapp', name: 'Kesari Threads' },
        lastActivityAt: '2026-12-19T09:00:00.000Z',
        lastMessagePreview: 'Is the silk dupatta in stock?',
      },
      {
        id: EARLIER_ID,
        status: 'resolved',
        channel: { id: id(0xe2), type: 'instagram', name: '@kesari.threads' },
        lastActivityAt: '2026-11-02T10:00:00.000Z',
        lastMessagePreview: 'Loved the lehenga',
      },
    ],
  });
  worker.use(
    http.get('/v1/conversations', () =>
      HttpResponse.json({ data: [conversation()], nextCursor: null }),
    ),
    http.get('/v1/conversations/counts', () =>
      HttpResponse.json({ all: 1, mine: 0, unassigned: 1, resolved: 0 }),
    ),
    http.post('/v1/conversations/:id/read', () => new HttpResponse(null, { status: 204 })),
    http.get(`/v1/conversations/${CONVERSATION_ID}`, () => HttpResponse.json(conversation())),
    http.get(`/v1/conversations/${CONVERSATION_ID}/messages`, () =>
      HttpResponse.json({ data: [], nextCursor: null }),
    ),
    http.get(`/v1/conversations/${CONVERSATION_ID}/notes`, () => HttpResponse.json({ data: [] })),
    http.get('/v1/canned-responses', () => HttpResponse.json({ data: [] })),
    http.get(`/v1/contacts/${CONTACT_ID}`, () => {
      store.contactGets += 1;
      if (options.contactStatus === 404) {
        return apiError(404, 'NOT_FOUND', 'Not found');
      }
      if (options.contactStatus === 500 && !store.recovered) {
        return apiError(500, 'INTERNAL', 'Broken');
      }
      return HttpResponse.json(contact());
    }),
    http.patch(`/v1/contacts/${CONTACT_ID}`, async ({ request }) => {
      const body = (await request.json()) as { name?: string; tags?: string[] };
      store.patches.push(body);
      if (body.name !== undefined) store.name = body.name;
      if (body.tags !== undefined) store.tags = body.tags;
      return HttpResponse.json(contact());
    }),
  );
  return store;
}

const rail = () => findVisibleByRole('complementary', 'Contact details');
const header = () => screen.findByRole('heading', { level: 2, name: /Meera/ });

describe('the contact panel (M1-27)', () => {
  beforeEach(async () => {
    await page.viewport(1600, 1000);
    mockSession(true);
    mockWorkspaces();
  });

  it('shows the identities, first seen, tags and the contact’s conversations at 2xl', async () => {
    mockInbox();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    expect(await panel.findByRole('heading', { level: 3, name: 'Meera Iyer' })).toBeVisible();
    expect(panel.getAllByText('+919812345678').length).toBeGreaterThan(0);
    expect(panel.getByText('@meera.styles')).toBeVisible();
    expect(panel.getByText('Not shared by the channel')).toBeVisible();
    expect(panel.getByText('First seen')).toBeVisible();
    expect(panel.getByText('VIP')).toBeVisible();
    // The open conversation is marked; the earlier one links to itself.
    expect(panel.getByText('This conversation')).toHaveAttribute('aria-current', 'page');
    expect(panel.getByRole('link', { name: 'Resolved conversation' })).toHaveAttribute(
      'href',
      `/inbox/${EARLIER_ID}`,
    );
    // From 2xl the drawer button is not shown: the panel is already on screen.
    expect(screen.queryByRole('button', { name: 'Contact details' })).toBeNull();
  });

  it('AC: saving the name updates the list row, the thread header and the panel', async () => {
    const store = mockInbox();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    await userEvent.click(await panel.findByRole('button', { name: 'Edit name' }));
    const input = await panel.findByRole('textbox', { name: /^Name/ });
    await waitFor(() => expect(input).toHaveFocus());
    // Validated on submit, never by disabling Save.
    await userEvent.clear(input);
    await userEvent.click(panel.getByRole('button', { name: 'Save name' }));
    const nameError = await panel.findByText('Enter a name.');
    await waitFor(() => expect(nameError).toBeVisible());
    expect(store.patches).toEqual([]);

    await userEvent.fill(input, 'Meera Iyer (Chennai)');
    await userEvent.click(panel.getByRole('button', { name: 'Save name' }));
    expect(
      await panel.findByRole('heading', { level: 3, name: 'Meera Iyer (Chennai)' }),
    ).toBeVisible();
    expect(store.patches).toEqual([{ name: 'Meera Iyer (Chennai)' }]);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Meera Iyer (Chennai)' }),
    ).toBeVisible();
    const list = await findVisibleByRole('region', 'Conversations');
    expect(await within(list).findByText('Meera Iyer (Chennai)')).toBeVisible();
  });

  it('AC: a teammate’s edit arrives live through realtime', async () => {
    const store = mockInbox();
    const { realtime } = renderApp(`/inbox/${CONVERSATION_ID}`);
    await header();
    realtime.serverConnects();
    await waitFor(() => expect(realtime.joins).toEqual([WS_A]));
    await within(await rail()).findByRole('heading', { level: 3, name: 'Meera Iyer' });
    const gets = store.contactGets;
    store.name = 'Meera I.';
    store.tags = ['VIP', 'Bridal'];
    realtime.push('conversation.updated', { workspaceId: WS_A, conversationId: CONVERSATION_ID });
    await waitFor(() => expect(store.contactGets).toBeGreaterThan(gets));
    const panel = within(await rail());
    expect(await panel.findByRole('heading', { level: 3, name: 'Meera I.' })).toBeVisible();
    expect(await panel.findByText('Bridal')).toBeVisible();
    expect(await screen.findByRole('heading', { level: 2, name: 'Meera I.' })).toBeVisible();
  });

  it('adds and removes tags, saving each change', async () => {
    const store = mockInbox();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    const tags = await panel.findByRole('combobox', { name: 'Tags' });
    await userEvent.fill(tags, 'Bridal');
    await userEvent.click(await screen.findByRole('option', { name: /Bridal/ }));
    await waitFor(() => expect(store.patches).toEqual([{ tags: ['VIP', 'Bridal'] }]));
    expect(await panel.findByText('Bridal')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: /Remove VIP/ }));
    await waitFor(() => expect(store.patches.at(-1)).toEqual({ tags: ['Bridal'] }));
  });

  it('typing a tag and pressing Enter at once adds it', async () => {
    const store = mockInbox();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    await userEvent.click(await panel.findByRole('combobox', { name: 'Tags' }));
    await userEvent.keyboard('Wholesale{Enter}');
    await waitFor(() => expect(store.patches).toEqual([{ tags: ['VIP', 'Wholesale'] }]));
  });

  it('below 2xl the panel opens in a drawer from the thread header', async () => {
    await page.viewport(1280, 900);
    mockInbox();
    renderApp(`/inbox/${CONVERSATION_ID}`);
    await header();
    expect(screen.queryByRole('complementary', { name: 'Contact details' })).toBeNull();
    await userEvent.click(await findVisibleByRole('button', 'Contact details'));
    const drawer = within(await screen.findByRole('dialog', { name: 'Contact details' }));
    expect(await drawer.findByRole('heading', { level: 3, name: 'Meera Iyer' })).toBeVisible();
    await userEvent.click(drawer.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a member without "contacts.edit" reads the name and tags but cannot change them', async () => {
    mockInbox();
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
          permissions: ['inbox.view_all'],
          availability: 'offline',
        }),
      ),
    );
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    await panel.findByRole('heading', { level: 3, name: 'Meera Iyer' });
    expect(panel.queryByRole('button', { name: 'Edit name' })).toBeNull();
    expect(panel.queryByRole('combobox', { name: 'Tags' })).toBeNull();
    expect(panel.getByText('VIP')).toBeVisible();
  });

  it('a failed load offers a retry; a contact not visible says so', async () => {
    const store = mockInbox({ contactStatus: 500 });
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    // The client retries a 5xx twice before showing the error.
    const retry = await panel.findByRole('button', { name: 'Try again' }, { timeout: 15000 });
    store.recovered = true;
    await userEvent.click(retry);
    expect(await panel.findByRole('heading', { level: 3, name: 'Meera Iyer' })).toBeVisible();
  });

  it('says the details are not available when the API answers 404', async () => {
    mockInbox({ contactStatus: 404 });
    renderApp(`/inbox/${CONVERSATION_ID}`);
    const panel = within(await rail());
    expect(await panel.findByText('These contact details are not available to you.')).toBeVisible();
  });
});
