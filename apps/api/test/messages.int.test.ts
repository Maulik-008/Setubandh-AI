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
import { parseAppEvent, seedChannel, seedConversation, seedMessage } from './support/inbox';

// M1-21 slice 2: POST /v1/conversations/:id/messages (idempotent send) and .../retry.
const PASSWORD = 'correct horse battery staple';

class CapturingQueue implements OutboundQueue {
  readonly jobs: MessageSendJob[] = [];
  isDown = false;
  enqueue(job: MessageSendJob): Promise<void> {
    if (this.isDown) return Promise.reject(new Error('connect ECONNREFUSED'));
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
    // These tests are about sending; "assign on reply" (M1-23) has its own describe below.
    await q(`UPDATE tenants SET assign_on_reply = false WHERE id = $1`, [id]);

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
    // While the message waits, a repeat queues its job again in case the first one was lost. The
    // job id is the message id, so the real queue drops it when the first is still there.
    const jobs = () => queue.jobs.slice(before).map((j) => j.messageId);
    const messageId = first.json<ThreadMessage>().id;
    expect(new Set(jobs())).toEqual(new Set([messageId]));
    await q(`UPDATE messages SET status = 'sent' WHERE id = $1`, [messageId]);
    const queuedSoFar = jobs().length;
    expect((await send(conversationId, { text: 'Thank you!' }, { key })).statusCode).toBe(200);
    expect(jobs()).toHaveLength(queuedSoFar);
    const [{ n }] = (await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND direction = 'out'`,
      [conversationId],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });

  it('fails a reply that could not be queued, so it never waits forever, and Retry sends it', async () => {
    const conversationId = await newConversation();
    queue.isDown = true;
    let res: Awaited<ReturnType<typeof send>>;
    try {
      res = await send(conversationId, { text: 'On its way' });
    } finally {
      queue.isDown = false;
    }
    expect(res.statusCode, res.body).toBe(201);
    const message = res.json<ThreadMessage>();
    expect(message).toMatchObject({
      status: 'failed',
      error: { code: 'not_queued', text: 'Something went wrong on our side. Try again.' },
    });
    const before = queue.jobs.length;
    const retried = await call(
      'POST',
      `/v1/conversations/${conversationId}/messages/${message.id}/retry`,
      ws.owner,
      { workspaceId: ws.id },
    );
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json<ThreadMessage>()).toMatchObject({ status: 'queued', error: null });
    expect(queue.jobs.slice(before).map((j) => j.messageId)).toEqual([message.id]);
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

  it('refuses a document reply on Instagram, and sends an image there (M1-25)', async () => {
    const instagram = await seedChannel(t.db.adminUrl, ws.id, 'Insta replies');
    await q(`UPDATE channels SET type = 'instagram' WHERE id = $1`, [instagram]);
    const { conversationId } = await seedConversation(t.db.adminUrl, ws.id, {
      channelId: instagram,
    });
    const pdf = await upload('invoice.pdf', 'application/pdf', Buffer.from('%PDF-1.7'));
    await complete(pdf);
    const refused = await send(conversationId, { fileId: pdf });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.details.fields.fileId).toBe(
      'Instagram does not accept files. Send an image, a video or an audio file.',
    );
    const png = await upload('kurta.png', 'image/png', Buffer.from('png-bytes'));
    await complete(png);
    expect((await send(conversationId, { fileId: png })).statusCode).toBe(201);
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

  describe('the 24-hour window and templates (M1-22)', () => {
    const closed = async (channelId = channel) =>
      (
        await seedConversation(t.db.adminUrl, ws.id, {
          channelId,
          texts: ['Thanks, will order later'],
          lastActivityAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
          windowExpiresAt: new Date(Date.now() - 6 * 60 * 60 * 1000),
        })
      ).conversationId;
    const seedTemplate = async (
      name: string,
      components: object[],
      options: { status?: string; channelId?: string } = {},
    ) => {
      const [row] = await q<{ id: string }>(
        `INSERT INTO wa_templates (id, tenant_id, channel_id, name, language, category, status, components)
         VALUES ($6, $1, $2, $3, 'en', 'UTILITY', $4, $5) RETURNING id`,
        [
          ws.id,
          options.channelId ?? channel,
          name,
          options.status ?? 'APPROVED',
          JSON.stringify(components),
          randomUUID(),
        ],
      );
      return row!.id;
    };
    const orderUpdate = [
      { type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Track order' }] },
    ];
    let templateId: string;

    beforeAll(async () => {
      templateId = await seedTemplate('order_update', orderUpdate);
    });

    it('AC: free text and files are refused outside the window with CONVERSATION_WINDOW_CLOSED, storing nothing', async () => {
      const conversationId = await closed();
      const before = queue.jobs.length;
      const text = await send(conversationId, { text: 'Are you still there?' });
      expect(text.statusCode, text.body).toBe(409);
      expect(text.json().error).toMatchObject({
        code: 'CONVERSATION_WINDOW_CLOSED',
        message: 'The 24-hour window is closed. Send an approved template to restart the chat.',
      });
      const fileId = await upload('photo.png', 'image/png', Buffer.from('png'));
      await complete(fileId);
      const file = await send(conversationId, { fileId });
      expect(file.json().error.code).toBe('CONVERSATION_WINDOW_CLOSED');
      expect(queue.jobs.length).toBe(before);
      const [{ n }] = (await q<{ n: string }>(
        `SELECT count(*) AS n FROM messages WHERE conversation_id = $1 AND direction = 'out'`,
        [conversationId],
      )) as [{ n: string }];
      expect(Number(n)).toBe(0);
    });

    it('refuses free text before the customer has written at all', async () => {
      const { conversationId } = await seedConversation(t.db.adminUrl, ws.id, {
        channelId: channel,
        windowExpiresAt: null,
      });
      expect((await send(conversationId, { text: 'Hi' })).json().error.code).toBe(
        'CONVERSATION_WINDOW_CLOSED',
      );
    });

    it('AC: an approved template with variables is stored as a template, queued, and previewed', async () => {
      const conversationId = await closed();
      const before = queue.jobs.length;
      const res = await send(conversationId, {
        template: { id: templateId, variables: ['Riya', 'A-104'] },
      });
      expect(res.statusCode, res.body).toBe(201);
      const message = threadMessageSchema.parse(res.json());
      expect(message).toMatchObject({
        direction: 'out',
        status: 'queued',
        content: {
          type: 'template',
          name: 'order_update',
          language: 'en',
          text: 'Hi Riya, your order A-104 is on its way.',
          variables: ['Riya', 'A-104'],
        },
      });
      expect(queue.jobs.slice(before).map((j) => j.messageId)).toEqual([message.id]);
      const [row] = await q<{ last_message_preview: string; type: string }>(
        `SELECT c.last_message_preview, m.type FROM conversations c
           JOIN messages m ON m.conversation_id = c.id WHERE c.id = $1 AND m.id = $2`,
        [conversationId, message.id],
      );
      expect(row).toEqual({
        last_message_preview: 'Hi Riya, your order A-104 is on its way.',
        type: 'template',
      });
    });

    it('also sends a template while the window is open', async () => {
      const res = await send(await newConversation(), {
        template: { id: templateId, variables: ['Riya', 'A-1'] },
      });
      expect(res.statusCode, res.body).toBe(201);
    });

    it('refuses a template with the wrong values, not approved, of another number, or needing a file', async () => {
      const conversationId = await closed();
      const field = async (payload: object) => {
        const res = await send(conversationId, payload);
        expect(res.statusCode, res.body).toBe(422);
        return res.json().error.details.fields.template as string;
      };
      expect(await field({ template: { id: templateId, variables: ['Riya'] } })).toBe(
        'This template needs 2 values.',
      );
      const pending = await seedTemplate('festive_offer', [{ type: 'BODY', text: 'Sale!' }], {
        status: 'PENDING',
      });
      expect(await field({ template: { id: pending } })).toMatch(/not approved/);
      const other = await seedChannel(t.db.adminUrl, ws.id, 'Second number');
      const elsewhere = await seedTemplate('hello', [{ type: 'BODY', text: 'Hello' }], {
        channelId: other,
      });
      expect(await field({ template: { id: elsewhere } })).toMatch(/this conversation/);
      expect(await field({ template: { id: randomUUID() } })).toMatch(/this conversation/);
      const media = await seedTemplate('catalogue', [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'New arrivals' },
      ]);
      expect(await field({ template: { id: media } })).toMatch(/file, code or link/);
    });

    it('refuses free text on a closed Instagram conversation with the plan sentence', async () => {
      const instagram = await seedChannel(t.db.adminUrl, ws.id, 'Insta');
      await q(`UPDATE channels SET type = 'instagram' WHERE id = $1`, [instagram]);
      const conversationId = await closed(instagram);
      const res = await send(conversationId, { text: 'Hi' });
      expect(res.json().error).toMatchObject({
        code: 'CONVERSATION_WINDOW_CLOSED',
        message:
          'The customer has to write first. Replies are allowed for 24 hours after their last message.',
      });
      expect(
        (await send(conversationId, { template: { id: templateId } })).json().error.details.fields
          .template,
      ).toBe('Templates can only be sent on WhatsApp.');
      const templates = await call(
        'GET',
        `/v1/conversations/${conversationId}/templates`,
        ws.owner,
        {
          workspaceId: ws.id,
        },
      );
      expect(templates.json()).toEqual({ data: [] });
    });

    it('AC: retrying a failed text outside the window is refused; a failed template may be retried', async () => {
      const conversationId = await closed();
      const retry = (id: string) =>
        call('POST', `/v1/conversations/${conversationId}/messages/${id}/retry`, ws.owner, {
          workspaceId: ws.id,
        });
      const { messageId: text } = await seedMessage(t.db.adminUrl, ws.id, {
        conversationId,
        channelId: channel,
        direction: 'out',
        content: { type: 'text', text: 'Late answer' },
        status: 'failed',
      });
      expect((await retry(text)).json().error.code).toBe('CONVERSATION_WINDOW_CLOSED');
      const { messageId: template } = await seedMessage(t.db.adminUrl, ws.id, {
        conversationId,
        channelId: channel,
        direction: 'out',
        content: {
          type: 'template',
          name: 'order_update',
          language: 'en',
          text: 'Hi Riya',
          variables: ['Riya', 'A-1'],
        },
        status: 'failed',
      });
      expect((await retry(template)).statusCode).toBe(200);
    });

    it('lists the approved templates of the conversation with variables and whether they can be sent', async () => {
      const conversationId = await closed();
      const res = await call('GET', `/v1/conversations/${conversationId}/templates`, ws.agent, {
        workspaceId: ws.id,
      });
      expect(res.statusCode, res.body).toBe(200);
      const data = res.json<{ data: { name: string }[] }>().data;
      expect(data.map((d) => d.name)).toEqual(['catalogue', 'order_update']);
      expect(data.find((d) => d.name === 'order_update')).toEqual({
        id: templateId,
        name: 'order_update',
        language: 'en',
        category: 'UTILITY',
        status: 'APPROVED',
        text: 'Hi {{1}}, your order {{2}} is on its way.',
        placeholders: [
          { part: 'body', key: '1' },
          { part: 'body', key: '2' },
        ],
        components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' }],
        unsendableReason: null,
      });
      expect(data.find((d) => d.name === 'catalogue')).toMatchObject({
        unsendableReason: expect.stringMatching(/file, code or link/),
      });
      expect(
        (
          await call('GET', `/v1/conversations/${conversationId}/templates`, ws.viewer, {
            workspaceId: ws.id,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await call('GET', `/v1/conversations/${randomUUID()}/templates`, ws.owner, {
            workspaceId: ws.id,
          })
        ).statusCode,
      ).toBe(404);
    });

    it('shows the window end on list rows', async () => {
      const conversationId = await closed();
      const row = await call('GET', `/v1/conversations/${conversationId}`, ws.owner, {
        workspaceId: ws.id,
      });
      expect(
        new Date(row.json<{ windowExpiresAt: string }>().windowExpiresAt).getTime(),
      ).toBeLessThan(Date.now());
    });
  });

  describe('assign to me when I reply (M1-23)', () => {
    const setting = (on: boolean) =>
      q(`UPDATE tenants SET assign_on_reply = $2 WHERE id = $1`, [ws.id, on]);
    const ownerMembership = async () =>
      (
        await q<{ id: string }>(
          `SELECT m.id FROM memberships m WHERE m.tenant_id = $1 AND m.role = 'owner'`,
          [ws.id],
        )
      )[0]!.id;
    const state = async (conversationId: string) => ({
      assignee: (
        await q<{ assignee_membership_id: string | null }>(
          `SELECT assignee_membership_id FROM conversations WHERE id = $1`,
          [conversationId],
        )
      )[0]!.assignee_membership_id,
      events: (
        await q<{ content: { event: string; actorName: string } }>(
          `SELECT content FROM messages WHERE conversation_id = $1 AND sender_type = 'system'`,
          [conversationId],
        )
      ).map((r) => r.content),
    });

    it('AC: the first reply to an unassigned conversation assigns it to the replier, with a system event before the reply', async () => {
      await setting(true);
      try {
        const conversationId = await newConversation();
        const res = await send(conversationId, { text: 'Let me check.' });
        expect(res.statusCode, res.body).toBe(201);
        expect(await state(conversationId)).toEqual({
          assignee: await ownerMembership(),
          events: [
            { type: 'system', event: 'assigned', actorName: 'Owner', assigneeName: 'Owner' },
          ],
        });
        const thread = (
          await call('GET', `/v1/conversations/${conversationId}/messages`, ws.owner, {
            workspaceId: ws.id,
          })
        ).json<{ data: ThreadMessage[] }>().data;
        // Newest first: the reply, then the system event, then the customer.
        expect(thread.map((m) => m.senderType)).toEqual(['agent', 'system', 'contact']);
        await expect
          .poll(() =>
            published.find(
              (e) => e.conversationId === conversationId && e.type === 'conversation.changed',
            ),
          )
          .toEqual({
            type: 'conversation.changed',
            tenantId: ws.id,
            conversationId,
            previousAssigneeMembershipId: null,
          });
        // A second reply assigns nothing more.
        await send(conversationId, { text: 'It is in stock.' });
        expect((await state(conversationId)).events).toHaveLength(1);
      } finally {
        await setting(false);
      }
    });

    it('never takes a conversation from a teammate, and does nothing when the setting is off', async () => {
      await setting(true);
      let owned: string;
      try {
        const agentMembership = (
          await q<{ id: string }>(
            `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id
             WHERE m.tenant_id = $1 AND u.name = 'Agent Asha'`,
            [ws.id],
          )
        )[0]!.id;
        owned = await newConversation(agentMembership);
        expect((await send(owned, { text: 'Owner here.' })).statusCode).toBe(201);
        expect(await state(owned)).toEqual({ assignee: agentMembership, events: [] });
      } finally {
        await setting(false);
      }
      const unassigned = await newConversation();
      expect((await send(unassigned, { text: 'Hello' })).statusCode).toBe(201);
      expect(await state(unassigned)).toEqual({ assignee: null, events: [] });
    });

    it('a replayed send (same key) assigns once', async () => {
      await setting(true);
      try {
        const conversationId = await newConversation();
        const key = randomUUID();
        await Promise.all([
          send(conversationId, { text: 'Hi' }, { key }),
          send(conversationId, { text: 'Hi' }, { key }),
        ]);
        expect((await state(conversationId)).events).toHaveLength(1);
      } finally {
        await setting(false);
      }
    });
  });
});
