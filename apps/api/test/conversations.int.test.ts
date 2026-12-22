import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  messageListResponseSchema,
  type ConversationCountsResponse,
  type ConversationListResponse,
  type MessageListResponse,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { parseAppEvent, seedChannel, seedConversation, seedMessage } from './support/inbox';

// M1-20: GET /v1/conversations (views, channel filter, search, cursor pages), counts, read.
const PASSWORD = 'correct horse battery staple';

interface Workspace {
  id: string;
  owner: string;
  agent: string;
  ownerMembershipId: string;
  agentMembershipId: string;
}

describe('conversations: the inbox list (M1-20)', () => {
  let t: AuthTestApp;
  let ws: Workspace;

  const ip = () => `10.83.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST',
    url: string,
    token: string | null,
    workspaceId?: string,
    payload?: object,
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, undefined, { email, password: PASSWORD })).json<{
      accessToken: string;
    }>().accessToken;

  /** A workspace with an owner and an agent (default permissions: no "see all"). */
  async function newWorkspace(): Promise<Workspace> {
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, undefined, {
      name: 'Owner',
      email,
      password: PASSWORD,
      workspaceName: 'Shop',
      acceptedTerms: true,
    });
    const owner = await login(email);
    const id = (await call('GET', '/v1/workspaces', owner)).json<{
      workspaces: { id: string }[];
    }>().workspaces[0]!.id;
    await call('POST', '/v1/auth/verify-email', null, undefined, {
      token: t.outbox.tokenFor(email),
    });
    const agentEmail = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', owner, id, { email: agentEmail, role: 'agent' });
    await call('POST', '/v1/auth/accept-invite', null, undefined, {
      token: t.outbox.tokenFor(agentEmail),
      name: 'Agent Asha',
      password: PASSWORD,
    });
    const agent = await login(agentEmail);
    const members = (await call('GET', '/v1/members', owner, id)).json<{
      members: { id: string; email: string }[];
    }>().members;
    return {
      id,
      owner,
      agent,
      ownerMembershipId: members.find((m) => m.email === email)!.id,
      agentMembershipId: members.find((m) => m.email === agentEmail)!.id,
    };
  }

  const list = async (token: string, workspaceId: string, query = '') => {
    const res = await call('GET', `/v1/conversations${query}`, token, workspaceId);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ConversationListResponse>();
  };
  const ids = (page: ConversationListResponse) => page.data.map((c) => c.id);
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

  // The shared workspace: five conversations on two channels.
  let unassignedNew: string;
  let unassignedOld: string;
  let ownersOne: string;
  let agentsOne: string;
  let resolvedOne: string;
  let otherChannel: string;

  beforeAll(async () => {
    t = await bootAuthApi();
    ws = await newWorkspace();
    const db = t.db.adminUrl;
    const channel = await seedChannel(db, ws.id, 'Boutique');
    otherChannel = await seedChannel(db, ws.id, 'Outlet');
    unassignedNew = (
      await seedConversation(db, ws.id, {
        channelId: channel,
        contactName: 'Riya Sharma',
        phone: '+919876543210',
        texts: ['Is the indigo kurta in stock?', 'Size M please'],
        lastActivityAt: minutesAgo(1),
      })
    ).conversationId;
    unassignedOld = (
      await seedConversation(db, ws.id, {
        channelId: otherChannel,
        contactName: 'Karan',
        texts: ['Where is my parcel?'],
        lastActivityAt: minutesAgo(30),
      })
    ).conversationId;
    ownersOne = (
      await seedConversation(db, ws.id, {
        channelId: channel,
        contactName: 'Meera',
        texts: ['Do you ship to Pune? 100%_sure'],
        assigneeMembershipId: ws.ownerMembershipId,
        lastActivityAt: minutesAgo(5),
      })
    ).conversationId;
    agentsOne = (
      await seedConversation(db, ws.id, {
        channelId: channel,
        contactName: 'Dev',
        texts: ['Thanks!'],
        assigneeMembershipId: ws.agentMembershipId,
        lastActivityAt: minutesAgo(10),
      })
    ).conversationId;
    resolvedOne = (
      await seedConversation(db, ws.id, {
        channelId: channel,
        contactName: 'Old customer',
        texts: ['All sorted'],
        status: 'resolved',
        lastActivityAt: minutesAgo(60),
      })
    ).conversationId;
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it('lists open conversations newest first, with the row fields the inbox shows', async () => {
    const page = await list(ws.owner, ws.id);
    expect(ids(page)).toEqual([unassignedNew, ownersOne, agentsOne, unassignedOld]);
    expect(page.nextCursor).toBeNull();
    expect(page.data[0]).toMatchObject({
      status: 'open',
      channel: { type: 'whatsapp', name: 'Boutique' },
      contact: { name: 'Riya Sharma', phone: '+919876543210' },
      assignee: null,
      lastMessagePreview: 'Size M please',
      unreadCount: 2,
    });
    expect(page.data[1]!.assignee).toEqual({ membershipId: ws.ownerMembershipId, name: 'Owner' });
  });

  it('filters by view and counts each view (owner sees all)', async () => {
    expect(ids(await list(ws.owner, ws.id, '?view=mine'))).toEqual([ownersOne]);
    expect(ids(await list(ws.owner, ws.id, '?view=unassigned'))).toEqual([
      unassignedNew,
      unassignedOld,
    ]);
    expect(ids(await list(ws.owner, ws.id, '?view=resolved'))).toEqual([resolvedOne]);
    const counts = await call('GET', '/v1/conversations/counts', ws.owner, ws.id);
    expect(counts.json<ConversationCountsResponse>()).toEqual({
      all: 4,
      mine: 1,
      unassigned: 2,
      resolved: 1,
    });
  });

  it('shows an agent without "see all" only their own and unassigned conversations', async () => {
    expect(ids(await list(ws.agent, ws.id))).toEqual([unassignedNew, agentsOne, unassignedOld]);
    expect(ids(await list(ws.agent, ws.id, '?view=mine'))).toEqual([agentsOne]);
    // A resolved conversation stays visible while it is unassigned.
    expect(ids(await list(ws.agent, ws.id, '?view=resolved'))).toEqual([resolvedOne]);
    const counts = await call('GET', '/v1/conversations/counts', ws.agent, ws.id);
    expect(counts.json<ConversationCountsResponse>()).toEqual({
      all: 3,
      mine: 1,
      unassigned: 2,
      resolved: 1,
    });
  });

  it('filters by channel, in the list and the counts', async () => {
    expect(ids(await list(ws.owner, ws.id, `?channelId=${otherChannel}`))).toEqual([unassignedOld]);
    const counts = await call(
      'GET',
      `/v1/conversations/counts?channelId=${otherChannel}`,
      ws.owner,
      ws.id,
    );
    expect(counts.json<ConversationCountsResponse>()).toMatchObject({ all: 1, unassigned: 1 });
  });

  it('AC: search finds a conversation by a word from a message', async () => {
    // "indigo" is in the first message, not the preview.
    expect(ids(await list(ws.owner, ws.id, '?q=indigo'))).toEqual([unassignedNew]);
    expect(ids(await list(ws.owner, ws.id, '?q=PARCEL'))).toEqual([unassignedOld]);
    // Name (part of it, any case) and phone digits.
    expect(ids(await list(ws.owner, ws.id, '?q=sharm'))).toEqual([unassignedNew]);
    expect(ids(await list(ws.owner, ws.id, '?q=98765'))).toEqual([unassignedNew]);
    // LIKE wildcards are literal.
    expect(ids(await list(ws.owner, ws.id, `?q=${encodeURIComponent('%')}`))).toEqual([]);
    // An Instagram handle, with or without the @ (M1-25).
    await adminQuery(
      t.db.adminUrl,
      `INSERT INTO contact_identities (id, tenant_id, contact_id, channel_type, channel_id, external_id, profile)
       SELECT gen_random_uuid(), tenant_id, contact_id, 'instagram', channel_id, '5432109876543210',
              '{"name": "Karan", "username": "karan.styles"}'
       FROM conversations WHERE id = $1`,
      [unassignedOld],
    );
    expect(ids(await list(ws.owner, ws.id, `?q=${encodeURIComponent('@karan.sty')}`))).toEqual([
      unassignedOld,
    ]);
    expect(ids(await list(ws.owner, ws.id, '?q=styles'))).toEqual([unassignedOld]);
    // Search works inside a view, and never reaches conversations the viewer may not see.
    expect(ids(await list(ws.owner, ws.id, '?view=resolved&q=sorted'))).toEqual([resolvedOne]);
    expect(ids(await list(ws.agent, ws.id, '?q=Pune'))).toEqual([]);
    expect(ids(await list(ws.owner, ws.id, '?q=Pune'))).toEqual([ownersOne]);
  });

  it('rejects invalid queries with 422', async () => {
    for (const query of ['?view=snoozed', '?limit=500', '?channelId=nope', '?cursor=abc', '?x=1']) {
      const res = await call('GET', `/v1/conversations${query}`, ws.owner, ws.id);
      expect(res.statusCode, query).toBe(422);
    }
  });

  it('AC: opening a conversation clears its unread count, and tells every open inbox', async () => {
    const subscriber = new Redis(inject('valkeyUrl'), { maxRetriesPerRequest: null });
    const events: unknown[] = [];
    subscriber.on('message', (_c: string, raw: string) => {
      const event = parseAppEvent(raw);
      if (event) events.push(event);
    });
    await subscriber.subscribe(APP_EVENTS_CHANNEL);
    try {
      const res = await call('POST', `/v1/conversations/${unassignedNew}/read`, ws.agent, ws.id);
      expect(res.statusCode, res.body).toBe(204);
      const row = (await list(ws.owner, ws.id)).data.find((c) => c.id === unassignedNew);
      expect(row?.unreadCount).toBe(0);
      await expect
        .poll(() => events)
        .toContainEqual({
          type: 'conversation.changed',
          tenantId: ws.id,
          conversationId: unassignedNew,
        });
    } finally {
      subscriber.disconnect();
    }
  });

  it('answers 404 when the viewer may not see the conversation, leaving it unread', async () => {
    const res = await call('POST', `/v1/conversations/${ownersOne}/read`, ws.agent, ws.id);
    expect(res.statusCode).toBe(404);
    expect((await list(ws.owner, ws.id)).data.find((c) => c.id === ownersOne)?.unreadCount).toBe(1);
    const missing = await call('POST', `/v1/conversations/${randomUUID()}/read`, ws.owner, ws.id);
    expect(missing.statusCode).toBe(404);
  });

  it('pages with a cursor: no row twice or missing, even with equal activity times', async () => {
    const big = await newWorkspace();
    const channel = await seedChannel(t.db.adminUrl, big.id);
    // 120 conversations sharing 12 activity times (microseconds included), in one statement.
    await adminQuery(
      t.db.adminUrl,
      `WITH c AS (
         INSERT INTO contacts (id, tenant_id, name)
         SELECT gen_random_uuid(), $1, 'Customer ' || g FROM generate_series(1, 120) g
         RETURNING id, name)
       INSERT INTO conversations (id, tenant_id, channel_id, contact_id, last_activity_at)
       SELECT gen_random_uuid(), $1, $2, c.id,
         timestamptz '2026-12-01 10:00:00.123456+00' + (substring(c.name from 10)::int % 12) * interval '1 second'
       FROM c`,
      [big.id, channel],
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: ConversationListResponse = await list(
        big.owner,
        big.id,
        `?limit=50${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...ids(page));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
  });

  it('stays fast with 5,000 conversations and 20,000 messages', async () => {
    const big = await newWorkspace();
    const channel = await seedChannel(t.db.adminUrl, big.id);
    await adminQuery(
      t.db.adminUrl,
      `WITH c AS (
         INSERT INTO contacts (id, tenant_id, name)
         SELECT gen_random_uuid(), $1, 'Customer ' || g FROM generate_series(1, 5000) g
         RETURNING id),
       conv AS (
         INSERT INTO conversations (id, tenant_id, channel_id, contact_id, last_activity_at, unread_count)
         SELECT gen_random_uuid(), $1, $2, c.id, now() - random() * interval '30 days', 1 FROM c
         RETURNING id, last_activity_at)
       INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
       SELECT gen_random_uuid(), $1, conv.id, $2, 'in', 'contact', 'text',
         jsonb_build_object('type', 'text', 'text', 'order ' || n || ' for ' || md5(conv.id::text)),
         conv.last_activity_at, conv.last_activity_at
       FROM conv, generate_series(1, 4) n`,
      [big.id, channel],
    );
    await adminQuery(t.db.adminUrl, 'ANALYZE conversations; ANALYZE messages; ANALYZE contacts');
    const timed = async (query: string) => {
      const started = performance.now();
      const page = await list(big.owner, big.id, query);
      return { page, ms: performance.now() - started };
    };
    const first = await timed('?limit=50');
    expect(first.page.data).toHaveLength(50);
    const counts = await call('GET', '/v1/conversations/counts', big.owner, big.id);
    expect(counts.json<ConversationCountsResponse>().all).toBe(5000);
    const search = await timed('?q=order');
    expect(search.page.data).toHaveLength(50);
    // Generous bounds for shared CI machines; production targets are in the M1-34 load test.
    expect(first.ms).toBeLessThan(1000);
    expect(search.ms).toBeLessThan(2000);
  });

  describe('the thread (M1-21)', () => {
    let channel: string;
    let thread: string;
    const content = {
      text: { type: 'text', text: 'Hello' },
      image: {
        type: 'image',
        media: { id: 'm1', mime: 'image/jpeg', sha256: null },
        caption: 'Front',
      },
      video: { type: 'video', media: { id: 'm2', mime: 'video/mp4', sha256: null }, caption: null },
      audio: { type: 'audio', media: { id: 'm3', mime: 'audio/ogg', sha256: null }, voice: true },
      document: {
        type: 'document',
        media: { id: 'm4', mime: 'application/pdf', sha256: null },
        caption: null,
        filename: 'invoice.pdf',
      },
      sticker: {
        type: 'sticker',
        media: { id: 'm5', mime: 'image/webp', sha256: null },
        animated: false,
      },
      location: {
        type: 'location',
        latitude: 19.07,
        longitude: 72.87,
        name: 'Shop',
        address: null,
      },
      contacts: { type: 'contacts', contacts: [{ name: 'Ravi', phones: ['+919800000001'] }] },
      reaction: { type: 'reaction', emoji: '👍', reactedToExternalId: 'wamid.1' },
      interactive_reply: {
        type: 'interactive_reply',
        kind: 'list',
        replyId: 'size-m',
        title: 'Size M',
        description: null,
      },
      button: { type: 'button', text: 'Track order', payload: null },
      unsupported: { type: 'unsupported', originalType: 'poll' },
    } as const;

    beforeAll(async () => {
      const db = t.db.adminUrl;
      channel = await seedChannel(db, ws.id, 'Thread shop');
      thread = (
        await seedConversation(db, ws.id, { channelId: channel, contactName: 'Asha', texts: [] })
      ).conversationId;
      const start = Date.now() - 3_600_000;
      for (const [i, c] of Object.values(content).entries()) {
        await seedMessage(db, ws.id, {
          conversationId: thread,
          channelId: channel,
          content: c,
          sentAt: new Date(start + i * 1000),
          attachment: 'media' in c ? { status: 'ready', mime: c.media.mime } : undefined,
        });
      }
      await seedMessage(db, ws.id, {
        conversationId: thread,
        channelId: channel,
        direction: 'out',
        senderMembershipId: ws.ownerMembershipId,
        content: { type: 'text', text: 'We open at 10' },
        status: 'failed',
        errorCode: '131047',
        errorText: 'More than 24 hours have passed since the customer last replied.',
        sentAt: new Date(start + 60_000),
      });
    });

    const messages = async (token: string, conversationId: string, query = '') => {
      const res = await call(
        'GET',
        `/v1/conversations/${conversationId}/messages${query}`,
        token,
        ws.id,
      );
      expect(res.statusCode, res.body).toBe(200);
      return res.json<MessageListResponse>();
    };

    it('AC: every inbound type comes back, newest first, with media and who sent it', async () => {
      const page = await messages(ws.owner, thread);
      expect(page.nextCursor).toBeNull();
      const [latest, ...inbound] = page.data;
      expect(latest).toMatchObject({
        direction: 'out',
        senderType: 'agent',
        sender: { membershipId: ws.ownerMembershipId, name: 'Owner' },
        status: 'failed',
        error: { code: '131047', text: expect.stringContaining('24 hours') },
        attachment: null,
      });
      expect(inbound.map((m) => m.content.type).reverse()).toEqual(Object.keys(content));
      for (const m of inbound) {
        expect(messageListResponseSchema.shape.data.element.parse(m)).toEqual(m);
        expect(m).toMatchObject({
          direction: 'in',
          senderType: 'contact',
          sender: null,
          status: null,
        });
        if ('media' in m.content) {
          expect(m.attachment).toMatchObject({ status: 'ready', mime: m.content.media.mime });
        } else {
          expect(m.attachment).toBeNull();
        }
      }
    });

    it('pages older messages with a cursor, none twice or missing', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: MessageListResponse = await messages(
          ws.owner,
          thread,
          `?limit=5${cursor ? `&cursor=${cursor}` : ''}`,
        );
        seen.push(...page.data.map((m) => m.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toHaveLength(Object.keys(content).length + 1);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it('returns the conversation header, and 404 to a member who may not see it', async () => {
      const res = await call('GET', `/v1/conversations/${thread}`, ws.owner, ws.id);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ id: thread, contact: { name: 'Asha' } });
      expect(
        (await call('GET', `/v1/conversations/${ownersOne}`, ws.agent, ws.id)).statusCode,
      ).toBe(404);
      const hidden = await call('GET', `/v1/conversations/${ownersOne}/messages`, ws.agent, ws.id);
      expect(hidden.statusCode).toBe(404);
      const bad = await call(
        'GET',
        `/v1/conversations/${thread}/messages?cursor=nope`,
        ws.owner,
        ws.id,
      );
      expect(bad.statusCode).toBe(422);
    });
  });
});
