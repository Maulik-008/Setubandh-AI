import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  threadMessageSchema,
  type MessageSendJob,
  type ThreadMessage,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { OUTBOUND_QUEUE_TOKEN, type OutboundQueue } from '../src/modules/inbox';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedChannel, seedConversation, seedMessage } from './support/inbox';

// M1-21 slice 2: POST /v1/conversations/:id/messages (idempotent send) and .../retry.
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

describe('messages: replying (M1-21)', () => {
  let t: AuthTestApp;
  const queue = new CapturingQueue();
  let ws: { id: string; owner: string; agent: string; viewer: string };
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

  const send = (
    conversationId: string,
    payload: object,
    options: { token?: string; key?: string | null } = {},
  ) =>
    call('POST', `/v1/conversations/${conversationId}/messages`, options.token ?? ws.owner, {
      workspaceId: ws.id,
      payload,
      key: options.key === undefined ? randomUUID() : options.key,
    });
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
  const upload = async (filename: string, mime: string, body: Buffer) => {
    const res = await call('POST', '/v1/files/upload-url', ws.owner, {
      workspaceId: ws.id,
      payload: { purpose: 'attachment', filename, mime, sizeBytes: body.length },
    });
    expect(res.statusCode, res.body).toBe(201);
    const ticket = res.json<{
      fileId: string;
      uploadUrl: string;
      headers: Record<string, string>;
    }>();
    expect(
      (await fetch(ticket.uploadUrl, { method: 'PUT', headers: ticket.headers, body })).status,
    ).toBe(200);
    return ticket.fileId;
  };
  const complete = async (fileId: string) =>
    expect(
      (await call('POST', `/v1/files/${fileId}/complete`, ws.owner, { workspaceId: ws.id }))
        .statusCode,
    ).toBe(200);

  beforeAll(async () => {
    t = await bootAuthApi({
      override: (b) => b.overrideProvider(OUTBOUND_QUEUE_TOKEN).useValue(queue),
    });
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      payload: { name: 'Owner', email, password: PASSWORD, workspaceName: 'Shop' },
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

    subscriber = new Redis(inject('valkeyUrl'));
    await subscriber.subscribe(APP_EVENTS_CHANNEL);
    subscriber.on('message', (_c: string, message: string) => {
      const event = JSON.parse(message) as Record<string, unknown>;
      if (event.tenantId === id) published.push(event);
    });
  }, 120_000);

  afterAll(async () => {
    subscriber?.disconnect();
    await t?.close();
  });

  it('AC: a reply is stored as queued, queued for sending, and shown to every open inbox', async () => {
    const conversationId = await newConversation();
    const before = queue.jobs.length;
    const res = await send(conversationId, { text: 'Yes, size M is in stock.' });
    expect(res.statusCode, res.body).toBe(201);
    const message = threadMessageSchema.parse(res.json());
    expect(message).toMatchObject({
      direction: 'out',
      senderType: 'agent',
      sender: { name: 'Owner' },
      content: { type: 'text', text: 'Yes, size M is in stock.' },
      status: 'queued',
      error: null,
      attachment: null,
    });
    expect(queue.jobs.slice(before)).toEqual([
      { tenantId: ws.id, messageId: message.id, messageCreatedAt: expect.any(String) },
    ]);
    const [conversation] = await q<{ last_message_preview: string; last_outbound_at: Date | null }>(
      `SELECT last_message_preview, last_outbound_at FROM conversations WHERE id = $1`,
      [conversationId],
    );
    expect(conversation!.last_message_preview).toBe('Yes, size M is in stock.');
    expect(conversation!.last_outbound_at).not.toBeNull();
    // The thread now ends with it.
    const thread = await call('GET', `/v1/conversations/${conversationId}/messages`, ws.owner, {
      workspaceId: ws.id,
    });
    expect(thread.json<{ data: ThreadMessage[] }>().data[0]!.id).toBe(message.id);
    await expect
      .poll(() => published.find((e) => e.messageId === message.id))
      .toEqual({ type: 'message.created', tenantId: ws.id, conversationId, messageId: message.id });
  });

  it('AC: the same Idempotency-Key sends once and answers with the first message', async () => {
    const conversationId = await newConversation();
    const key = randomUUID();
    const before = queue.jobs.length;
    const [first, second] = await Promise.all([
      send(conversationId, { text: 'Thank you!' }, { key }),
      send(conversationId, { text: 'Thank you!' }, { key }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
    expect(first.json<ThreadMessage>().id).toBe(second.json<ThreadMessage>().id);
    const again = await send(conversationId, { text: 'Thank you!' }, { key });
    expect(again.statusCode).toBe(200);
    expect(queue.jobs.length).toBe(before + 1);
    const [{ n }] = (await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND direction = 'out'`,
      [conversationId],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });

  it('keeps keys per member: another member may use the same key', async () => {
    const conversationId = await newConversation();
    const key = randomUUID();
    expect((await send(conversationId, { text: 'One' }, { key })).statusCode).toBe(201);
    expect((await send(conversationId, { text: 'Two' }, { key, token: ws.agent })).statusCode).toBe(
      201,
    );
  });

  it('rejects a missing or malformed key, empty or oversized text, and unknown fields with 422', async () => {
    const conversationId = await newConversation();
    const missing = await send(conversationId, { text: 'Hi' }, { key: null });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.details.fields).toHaveProperty('Idempotency-Key');
    expect((await send(conversationId, { text: 'Hi' }, { key: 'bad key!' })).statusCode).toBe(422);
    expect((await send(conversationId, {})).statusCode).toBe(422);
    expect((await send(conversationId, { text: '   ' })).statusCode).toBe(422);
    expect((await send(conversationId, { text: 'x'.repeat(4097) })).statusCode).toBe(422);
    expect((await send(conversationId, { text: 'Hi', to: '+911' })).statusCode).toBe(422);
  });

  it('answers 403 without inbox.reply, and 404 to an agent who may not see the conversation', async () => {
    const conversationId = await newConversation();
    expect((await send(conversationId, { text: 'Hi' }, { token: ws.viewer })).statusCode).toBe(403);
    const members = (await call('GET', '/v1/members', ws.owner, { workspaceId: ws.id })).json<{
      members: { id: string; role: string }[];
    }>().members;
    const ownerMembership = members.find((m) => m.role === 'owner')!.id;
    const ownersConversation = await newConversation(ownerMembership);
    expect((await send(ownersConversation, { text: 'Hi' }, { token: ws.agent })).statusCode).toBe(
      404,
    );
    expect((await send(randomUUID(), { text: 'Hi' })).statusCode).toBe(404);
  });

  it('AC: sends an attached file as media with a caption, and a document with its name', async () => {
    const conversationId = await newConversation();
    const image = await upload('kurta.png', 'image/png', Buffer.from('fake png bytes'));
    await complete(image);
    const res = await send(conversationId, { text: 'Here it is', fileId: image });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json<ThreadMessage>()).toMatchObject({
      content: { type: 'image', caption: 'Here it is' },
      attachment: { status: 'ready', mime: 'image/png' },
    });
    const doc = await upload('Invoice 12.pdf', 'application/pdf', Buffer.from('%PDF-1.7'));
    await complete(doc);
    const sent = await send(conversationId, { fileId: doc });
    expect(sent.json<ThreadMessage>()).toMatchObject({
      content: { type: 'document', filename: 'Invoice 12.pdf', caption: null },
      attachment: { status: 'ready', filename: 'Invoice 12.pdf' },
    });
    const [preview] = await q<{ last_message_preview: string }>(
      `SELECT last_message_preview FROM conversations WHERE id = $1`,
      [conversationId],
    );
    expect(preview!.last_message_preview).toMatch(/Invoice 12\.pdf|Document/);
  });

  it('refuses a file that is not uploaded yet, and audio with a caption', async () => {
    const conversationId = await newConversation();
    const pending = await upload('kurta.png', 'image/png', Buffer.from('bytes'));
    expect((await send(conversationId, { fileId: pending })).statusCode).toBe(409);
    expect((await send(conversationId, { fileId: randomUUID() })).statusCode).toBe(404);
    const audio = await upload('note.ogg', 'audio/ogg', Buffer.from('OggS'));
    await complete(audio);
    const res = await send(conversationId, { fileId: audio, text: 'Listen' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty('text');
    expect((await send(conversationId, { fileId: audio })).statusCode).toBe(201);
  });

  it('answers 409 when the channel is disconnected', async () => {
    const other = await seedChannel(t.db.adminUrl, ws.id, 'Old number');
    const { conversationId } = await seedConversation(t.db.adminUrl, ws.id, { channelId: other });
    await q(`UPDATE channels SET status = 'disconnected' WHERE id = $1`, [other]);
    const res = await send(conversationId, { text: 'Hello?' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CHANNEL_DISCONNECTED');
  });

  it('AC: Retry sends a failed message again; anything else is 409', async () => {
    const conversationId = await newConversation();
    const { messageId } = await seedMessage(t.db.adminUrl, ws.id, {
      conversationId,
      channelId: channel,
      direction: 'out',
      content: { type: 'text', text: 'Your order shipped' },
      status: 'failed',
      errorCode: '131047',
      errorText: 'More than 24 hours have passed.',
    });
    const before = queue.jobs.length;
    const retry = (id: string, token = ws.owner) =>
      call('POST', `/v1/conversations/${conversationId}/messages/${id}/retry`, token, {
        workspaceId: ws.id,
      });
    const res = await retry(messageId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ThreadMessage>()).toMatchObject({
      id: messageId,
      status: 'queued',
      error: null,
    });
    expect(queue.jobs.slice(before).map((j) => j.messageId)).toEqual([messageId]);
    // Now queued: a second retry is refused, as is retrying an inbound message.
    expect((await retry(messageId)).statusCode).toBe(409);
    const { messageId: inbound } = await seedMessage(t.db.adminUrl, ws.id, {
      conversationId,
      channelId: channel,
      content: { type: 'text', text: 'Hi' },
    });
    expect((await retry(inbound)).statusCode).toBe(409);
    expect((await retry(randomUUID())).statusCode).toBe(404);
    expect((await retry(messageId, ws.viewer)).statusCode).toBe(403);
  });
});
