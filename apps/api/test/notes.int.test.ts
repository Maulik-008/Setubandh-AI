import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  noteListResponseSchema,
  noteSchema,
  type MessageSendJob,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { OUTBOUND_QUEUE_TOKEN, type OutboundQueue } from '../src/modules/inbox';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { parseAppEvent, seedChannel, seedConversation } from './support/inbox';

// M1-21 slice 3: private notes and @mentions (FR-INBOX-16).
const PASSWORD = 'correct horse battery staple';

class CapturingQueue implements OutboundQueue {
  readonly jobs: MessageSendJob[] = [];
  enqueue(job: MessageSendJob): Promise<void> {
    this.jobs.push(job);
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

describe('notes: private notes and mentions (M1-21)', () => {
  let t: AuthTestApp;
  const queue = new CapturingQueue();
  let ws: { id: string; owner: string; agent: string; viewer: string };
  let members: { owner: string; agent: string; viewer: string };
  let channel: string;
  let subscriber: Redis;
  const published: Record<string, unknown>[] = [];

  const ip = () => `10.84.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST',
    url: string,
    token: string | null,
    options: { workspaceId?: string; payload?: object; key?: string | null } = {},
  ) =>
    t.app.inject({
      method,
      url,
      payload: options.payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.workspaceId ? { 'x-workspace-id': options.workspaceId } : {}),
        ...(options.key ? { 'idempotency-key': options.key } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { payload: { email, password: PASSWORD } })).json<{
      accessToken: string;
    }>().accessToken;
  const invite = async (owner: string, workspaceId: string, role: string, name: string) => {
    const email = `${randomUUID()}@example.com`;
    const sent = await call('POST', '/v1/invitations', owner, {
      workspaceId,
      payload: { email, role },
    });
    expect(sent.statusCode, sent.body).toBe(201);
    await call('POST', '/v1/auth/accept-invite', null, {
      payload: { token: t.outbox.tokenFor(email), name, password: PASSWORD },
    });
    return login(email);
  };

  const note = (conversationId: string, payload: object, token: string = ws.owner) =>
    call('POST', `/v1/conversations/${conversationId}/notes`, token, {
      workspaceId: ws.id,
      payload,
    });
  const notesOf = (conversationId: string, token: string = ws.owner) =>
    call('GET', `/v1/conversations/${conversationId}/notes`, token, { workspaceId: ws.id });
  const notificationsOf = (membershipId: string) =>
    q<{ type: string; data: Record<string, unknown>; read_at: Date | null }>(
      `SELECT type, data, read_at FROM notifications WHERE membership_id = $1 ORDER BY created_at`,
      [membershipId],
    );
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);
  const newConversation = async (assignee: string | null = null) =>
    (
      await seedConversation(t.db.adminUrl, ws.id, {
        channelId: channel,
        texts: ['Is the indigo kurta in stock?'],
        assigneeMembershipId: assignee,
      })
    ).conversationId;
  beforeAll(async () => {
    t = await bootAuthApi({
      override: (b) => b.overrideProvider(OUTBOUND_QUEUE_TOKEN).useValue(queue),
    });
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      payload: {
        name: 'Owner',
        email,
        password: PASSWORD,
        workspaceName: 'Shop',
        acceptedTerms: true,
      },
    });
    const owner = await login(email);
    const id = (await call('GET', '/v1/workspaces', owner)).json<{ workspaces: { id: string }[] }>()
      .workspaces[0]!.id;
    await call('POST', '/v1/auth/verify-email', null, {
      payload: { token: t.outbox.tokenFor(email) },
    });
    ws = {
      id,
      owner,
      agent: await invite(owner, id, 'agent', 'Agent Asha'),
      // Invitations offer admin and agent only; a viewer (no permissions) is set directly.
      viewer: await invite(owner, id, 'agent', 'Viewer Vik'),
    };
    await adminQuery(
      t.db.adminUrl,
      `UPDATE memberships SET role = 'viewer' WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE name = 'Viewer Vik' ORDER BY created_at DESC LIMIT 1)`,
      [id],
    );
    channel = await seedChannel(t.db.adminUrl, id, 'Boutique');
    const list = (await call('GET', '/v1/members', owner, { workspaceId: id })).json<{
      members: { id: string; name: string }[];
    }>().members;
    const byName = (name: string) => list.find((m) => m.name === name)!.id;
    members = { owner: byName('Owner'), agent: byName('Agent Asha'), viewer: byName('Viewer Vik') };

    subscriber = new Redis(inject('valkeyUrl'));
    await subscriber.subscribe(APP_EVENTS_CHANNEL);
    subscriber.on('message', (_c: string, message: string) => {
      const event = parseAppEvent(message);
      if (event?.tenantId === id) published.push(event);
    });
  }, 120_000);

  afterAll(async () => {
    subscriber?.disconnect();
    await t?.close();
  });

  it('AC: a note is stored, never reaches the customer, and shows in the thread with its author', async () => {
    const conversationId = await newConversation();
    const before = queue.jobs.length;
    const res = await note(conversationId, { body: '  Customer prefers delivery after 6 pm.  ' });
    expect(res.statusCode, res.body).toBe(201);
    const created = noteSchema.parse(res.json());
    expect(created).toMatchObject({
      conversationId,
      author: { membershipId: members.owner, name: 'Owner' },
      body: 'Customer prefers delivery after 6 pm.',
      mentions: [],
    });
    // Nothing went to the channel: no job, no message, the preview is unchanged.
    expect(queue.jobs.length).toBe(before);
    const [counts] = await q<{ out: number; preview: string }>(
      `SELECT (SELECT count(*)::int FROM messages WHERE conversation_id = $1 AND direction = 'out') AS out,
              (SELECT last_message_preview FROM conversations WHERE id = $1) AS preview`,
      [conversationId],
    );
    expect(counts).toEqual({ out: 0, preview: 'Is the indigo kurta in stock?' });
    const list = noteListResponseSchema.parse((await notesOf(conversationId)).json());
    expect(list.data.map((n) => n.id)).toEqual([created.id]);
    await expect
      .poll(() => published.find((e) => e.type === 'note.created' && e.noteId === created.id))
      .toEqual({ type: 'note.created', tenantId: ws.id, conversationId, noteId: created.id });
  });

  it('AC: a mention notifies that member (row and realtime event), with no message text', async () => {
    const conversationId = await newConversation();
    const res = await note(conversationId, {
      body: '@Agent Asha can you confirm the size?',
      mentions: [members.agent, members.agent],
    });
    expect(res.statusCode, res.body).toBe(201);
    const created = noteSchema.parse(res.json());
    expect(created.mentions).toEqual([{ membershipId: members.agent, name: 'Agent Asha' }]);
    const rows = await notificationsOf(members.agent);
    const mine = rows.filter((r) => r.data.noteId === created.id);
    expect(mine).toEqual([
      {
        type: 'mention',
        read_at: null,
        data: {
          conversationId,
          noteId: created.id,
          authorMembershipId: members.owner,
          authorName: 'Owner',
          excerpt: '@Agent Asha can you confirm the size?',
        },
      },
    ]);
    await expect
      .poll(() =>
        published.find(
          (e) => e.type === 'notification.created' && e.membershipId === members.agent,
        ),
      )
      .toEqual({
        type: 'notification.created',
        tenantId: ws.id,
        conversationId,
        membershipId: members.agent,
        notificationId: expect.any(String),
        notificationType: 'mention',
      });
    // The author is not notified.
    expect(
      (await notificationsOf(members.owner)).filter((r) => r.data.noteId === created.id),
    ).toEqual([]);
  });

  it('does not notify the author for a self-mention', async () => {
    const conversationId = await newConversation();
    const res = await note(conversationId, { body: 'Reminder for me', mentions: [members.owner] });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ id: string }>().id;
    expect((await notificationsOf(members.owner)).filter((r) => r.data.noteId === id)).toEqual([]);
  });

  it('refuses a mention of someone who cannot see the conversation, or is not a member', async () => {
    // Assigned to the owner: the agent (no "see all") cannot see it.
    const conversationId = await newConversation(members.owner);
    const hidden = await note(conversationId, { body: 'Look', mentions: [members.agent] });
    expect(hidden.statusCode).toBe(422);
    expect(hidden.json().error.details.fields.mentions).toMatch(/Agent Asha cannot see/);
    const stranger = await note(conversationId, { body: 'Look', mentions: [randomUUID()] });
    expect(stranger.statusCode).toBe(422);
    const [{ n }] = (await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM notes WHERE conversation_id = $1`,
      [conversationId],
    )) as [{ n: number }];
    expect(n).toBe(0);
  });

  it('validates the body and refuses unknown fields with 422', async () => {
    const conversationId = await newConversation();
    expect((await note(conversationId, { body: '   ' })).statusCode).toBe(422);
    expect((await note(conversationId, { body: 'x'.repeat(4001) })).statusCode).toBe(422);
    expect((await note(conversationId, { body: 'Hi', private: false })).statusCode).toBe(422);
    expect((await note(conversationId, { body: 'Hi', mentions: ['nope'] })).statusCode).toBe(422);
  });

  it('answers 403 without inbox.reply, and 404 when the conversation is not visible', async () => {
    const conversationId = await newConversation();
    expect((await note(conversationId, { body: 'Hi' }, ws.viewer)).statusCode).toBe(403);
    const ownersConversation = await newConversation(members.owner);
    expect((await note(ownersConversation, { body: 'Hi' }, ws.agent)).statusCode).toBe(404);
    expect((await notesOf(ownersConversation, ws.agent)).statusCode).toBe(404);
    expect((await notesOf(randomUUID())).statusCode).toBe(404);
  });

  it('lists notes oldest first, with "Former member" for a removed author', async () => {
    const conversationId = await newConversation();
    await note(conversationId, { body: 'First' }, ws.agent);
    await note(conversationId, { body: 'Second' });
    await q(
      `UPDATE notes SET author_membership_id = $1 WHERE body = 'First' AND conversation_id = $2`,
      [randomUUID(), conversationId],
    );
    const list = noteListResponseSchema.parse((await notesOf(conversationId)).json()).data;
    expect(list.map((n) => [n.body, n.author.name])).toEqual([
      ['First', 'Former member'],
      ['Second', 'Owner'],
    ]);
  });
});
