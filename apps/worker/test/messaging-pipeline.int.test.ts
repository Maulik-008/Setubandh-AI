import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createSecretBox, sealPageCredentials } from '@setubandh/channels';
import { migrate, type Database } from '@setubandh/db';
import {
  MEDIA_DOWNLOAD_JOB,
  MESSAGE_SEND_JOB,
  META_EVENT_JOB,
  OUTBOUND_QUEUE,
} from '@setubandh/shared';
import {
  adminQuery,
  createTestDatabase,
  graphError,
  startFakeGraph,
  testEnv,
  type FakeGraph,
  type TestDatabase,
} from '@setubandh/testing';
import { DelayedError, Queue, type Job } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/core/database';
import { ENV } from '../src/core/env';
import { ObjectStorage } from '../src/core/storage';
import { attachmentKey, MediaDownloadProcessor } from '../src/modules/media';
import { MessageSendProcessor } from '../src/modules/outbound';
import {
  EchoBeforeSendError,
  EVENT_ORDER_MAX_WAIT_MS,
  MetaEventProcessor,
} from '../src/modules/webhooks';

// M1-25: Messenger and Instagram deliveries become contacts, conversations and messages; echoes,
// deliveries and reads; replies go out through the Page. Real Postgres, Valkey and S3; a fake
// Graph API answers profile lookups, sends and serves the CDN media.
describe('Messenger and Instagram pipeline (M1-25)', () => {
  let app: INestApplicationContext;
  let processor: MetaEventProcessor;
  let graph: FakeGraph;
  let testDb: TestDatabase;
  let env: Record<string, string>;
  const tenant = uuidv7();
  const messenger = uuidv7();
  const instagram = uuidv7();
  const PAGE = '106540352242901';
  const IG = '17841400000000001';
  const TOKEN = 'EAAG-page-token';
  let seq = 0;
  let clock = Date.parse('2026-12-20T10:00:00Z');
  const nextAt = () => (clock += 60_000);
  const newCustomer = () => `${6_781_234_500_000_000 + (seq += 1)}`;

  type Item = Record<string, unknown>;
  const delivery = (object: 'page' | 'instagram', items: Item[]) => ({
    object,
    entry: [{ id: object === 'page' ? PAGE : IG, time: clock, messaging: items }],
  });
  const fromCustomer = (customer: string, message: Item, at = nextAt()) => ({
    sender: { id: customer },
    recipient: { id: PAGE },
    timestamp: at,
    message: { mid: `m_${uuidv7()}`, ...message },
  });
  const echo = (customer: string, message: Item, at = nextAt()) => ({
    sender: { id: PAGE },
    recipient: { id: customer },
    timestamp: at,
    message: { mid: `m_${uuidv7()}`, is_echo: true, ...message },
  });

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);
  const job = (webhookEventId: string, attemptsMade = 0) =>
    ({
      id: webhookEventId,
      name: META_EVENT_JOB,
      data: { webhookEventId },
      attemptsMade,
      opts: { attempts: 5 },
    }) as unknown as Job;
  const store = async (payload: unknown) => {
    const id = uuidv7();
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload)
       VALUES ($1, 'meta', $2, '{}', $3)`,
      [id, tenant, JSON.stringify(payload)],
    );
    return id;
  };
  const run = async (payload: unknown, attemptsMade = 0) =>
    processor.process(job(await store(payload), attemptsMade));

  const conversationOf = async (customer: string) =>
    (
      await q<{
        id: string;
        channel_id: string;
        status: string;
        unread_count: number;
        last_message_preview: string;
        window_expires_at: Date | null;
        contact_name: string;
        phone_e164: string | null;
        profile: { name: string | null; username: string | null };
      }>(
        `SELECT c.id, c.channel_id, c.status, c.unread_count, c.last_message_preview,
                c.window_expires_at, ct.name AS contact_name, ct.phone_e164, i.profile
         FROM conversations c
         JOIN contacts ct ON ct.id = c.contact_id
         JOIN contact_identities i ON i.contact_id = c.contact_id AND i.channel_id = c.channel_id
         WHERE i.external_id = $1`,
        [customer],
      )
    )[0];
  const messagesOf = (conversationId: string) =>
    q<{
      id: string;
      direction: string;
      sender_type: string;
      status: string | null;
      type: string;
      content: Record<string, unknown>;
    }>(
      `SELECT id, direction, sender_type, status, type, content FROM messages
       WHERE conversation_id = $1 ORDER BY sent_at`,
      [conversationId],
    );
  const profileCalls = () => graph.calls.filter((c) => c.method === 'GET');

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    graph = await startFakeGraph();
    const s3 = inject('s3');
    env = {
      ...testEnv(),
      NODE_ENV: 'test',
      REDIS_URL: `${inject('valkeyUrl')}/9`,
      DATABASE_URL: testDb.appUrl,
      META_GRAPH_BASE_URL: graph.url,
      META_APP_ID: '424242',
      S3_ENDPOINT: s3.endpoint,
      S3_BUCKET: s3.bucket,
      S3_ACCESS_KEY: s3.accessKey,
      S3_SECRET_KEY: s3.secretKey,
    };
    const sealed = sealPageCredentials(createSecretBox(env.ENCRYPTION_KEY!), {
      pageAccessToken: TOKEN,
    });
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `shop-${tenant}`],
    );
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'messenger', 'Shop Page', $3, $4, $5),
              ($6, $2, 'instagram', '@shop', $7, $8, $5)`,
      [
        messenger,
        tenant,
        PAGE,
        JSON.stringify({ pageId: PAGE }),
        sealed,
        instagram,
        IG,
        JSON.stringify({ pageId: PAGE, username: 'shop' }),
      ],
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    processor = app.get(MetaEventProcessor);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await graph?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    graph.reset();
    graph.on('GET', /^\d+$/, (call) => ({
      body: String(call.query.fields).includes('username')
        ? { name: `IG ${call.path}`, username: `user${call.path.slice(-4)}` }
        : { first_name: 'Riya', last_name: `S${call.path.slice(-4)}` },
    }));
  });

  describe('inbound', () => {
    it('AC: a Messenger message reaches the inbox, named from the profile, exactly once', async () => {
      const customer = newCustomer();
      const payload = delivery('page', [fromCustomer(customer, { text: 'Is the kurta in blue?' })]);
      expect(await run(payload)).toMatchObject({ status: 'processed', stored: 1 });
      expect(await run(payload)).toMatchObject({ status: 'processed', stored: 0, duplicates: 1 });

      const conversation = await conversationOf(customer);
      expect(conversation).toMatchObject({
        channel_id: messenger,
        status: 'open',
        unread_count: 1,
        last_message_preview: 'Is the kurta in blue?',
        contact_name: `Riya S${customer.slice(-4)}`,
        phone_e164: null,
      });
      expect(conversation!.window_expires_at).not.toBeNull();
      // The lookup used the Page token and ran once (the redelivery knew the customer).
      expect(profileCalls()).toHaveLength(1);
      expect(profileCalls()[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(profileCalls()[0]!.path).toBe(customer);
    });

    it('AC: an Instagram story reply keeps the story context, and the contact keeps the username', async () => {
      const customer = newCustomer();
      await run(
        delivery('instagram', [
          fromCustomer(customer, {
            text: 'Is this in red?',
            reply_to: { story: { url: 'https://cdn.test/story/1', id: '17920000000000001' } },
          }),
        ]),
      );
      const conversation = await conversationOf(customer);
      expect(conversation).toMatchObject({
        channel_id: instagram,
        contact_name: `IG ${customer}`,
        profile: { name: `IG ${customer}`, username: `user${customer.slice(-4)}` },
        last_message_preview: 'Is this in red?',
      });
      const [message] = await messagesOf(conversation!.id);
      expect(message).toMatchObject({
        type: 'story_reply',
        content: {
          type: 'story_reply',
          text: 'Is this in red?',
          storyUrl: 'https://cdn.test/story/1',
          storyId: '17920000000000001',
        },
      });
    });

    it('a failed profile lookup still stores the message; the next message names the contact', async () => {
      const customer = newCustomer();
      graph.reset();
      graph.on('GET', customer, { status: 400, body: graphError(100, 'Unsupported get request') });
      expect(await run(delivery('page', [fromCustomer(customer, { text: 'Hi' })]))).toMatchObject({
        stored: 1,
      });
      expect((await conversationOf(customer))!.contact_name).toBe('Messenger customer');

      graph.reset();
      graph.on('GET', customer, { body: { name: 'Kabir Mehta' } });
      await run(delivery('page', [fromCustomer(customer, { text: 'Hello again' })]));
      expect((await conversationOf(customer))!.contact_name).toBe('Kabir Mehta');
    });

    it('a lookup that times out does not hold up the message', async () => {
      const customer = newCustomer();
      graph.reset();
      graph.on('GET', customer, { delayMs: 6_000, body: { name: 'Too late' } });
      const started = Date.now();
      await run(delivery('page', [fromCustomer(customer, { text: 'Anyone there?' })]));
      expect(Date.now() - started).toBeLessThan(5_900);
      expect((await conversationOf(customer))!.contact_name).toBe('Messenger customer');
    }, 15_000);

    it('copies an image from the CDN URL into object storage', async () => {
      const customer = newCustomer();
      graph.on('GET', 'photo-1', { body: { pretend: 'jpeg bytes' } });
      await run(
        delivery('page', [
          fromCustomer(customer, {
            attachments: [{ type: 'image', payload: { url: `${graph.url}/cdn/photo-1` } }],
          }),
        ]),
      );
      const conversation = await conversationOf(customer);
      const [attachment] = await q<{ id: string; status: string }>(
        `SELECT a.id, a.status FROM attachments a JOIN messages m ON m.id = a.message_id
         WHERE m.conversation_id = $1`,
        [conversation!.id],
      );
      // The app's own media worker may already have stored it; either way the file ends up stored.
      expect(['pending', 'ready']).toContain(attachment!.status);
      const outcome = await app.get(MediaDownloadProcessor).process({
        id: attachment!.id,
        name: MEDIA_DOWNLOAD_JOB,
        data: { tenantId: tenant, attachmentId: attachment!.id },
        attemptsMade: 0,
        opts: { attempts: 5 },
      } as unknown as Job);
      expect(['ready', 'already_done']).toContain(outcome.status);
      const [stored] = await q<{ status: string; storage_key: string | null }>(
        `SELECT status, storage_key FROM attachments WHERE id = $1`,
        [attachment!.id],
      );
      expect(stored).toEqual({
        status: 'ready',
        storage_key: attachmentKey(tenant, attachment!.id),
      });
      // No token goes to the CDN.
      const cdnCall = graph.calls.find((c) => c.path === 'photo-1')!;
      expect(cdnCall.headers.authorization).toBeUndefined();
    });
  });

  describe('echoes (AC: a reply typed in Meta Business Suite appears labelled)', () => {
    it('stores an echo from Meta’s inbox as sent outside Orbit, and skips our own', async () => {
      const customer = newCustomer();
      await run(delivery('page', [fromCustomer(customer, { text: 'Do you deliver to Pune?' })]));
      const conversation = await conversationOf(customer);

      expect(
        await run(delivery('page', [echo(customer, { text: 'Yes, in 2 days' })])),
      ).toMatchObject({ stored: 1 });
      expect(
        await run(delivery('page', [echo(customer, { text: 'Sent by us', app_id: 424242 })])),
      ).toMatchObject({ stored: 0 });

      const messages = await messagesOf(conversation!.id);
      expect(messages.map((m) => [m.direction, m.sender_type, m.status])).toEqual([
        ['in', 'contact', null],
        ['out', 'outside', 'sent'],
      ]);
      const after = await conversationOf(customer);
      expect(after).toMatchObject({ last_message_preview: 'Yes, in 2 days', unread_count: 1 });
    });

    it('an echo to a customer with no conversation stores nothing', async () => {
      expect(
        await run(delivery('page', [echo(newCustomer(), { text: 'Hello from the Page' })])),
      ).toMatchObject({ status: 'processed', stored: 0 });
    });

    it('waits for the message it answers when that one is not stored yet', async () => {
      const customer = newCustomer();
      const other = newCustomer();
      await run(delivery('page', [fromCustomer(other, { text: 'Hi' })]));
      const message = await store(delivery('page', [fromCustomer(customer, { text: 'Hi' })]));
      const reply = await store(
        delivery('page', [echo(customer, { text: 'Hello from the Page' })]),
      );
      const elsewhere = await store(delivery('page', [echo(other, { text: 'To someone else' })]));

      const moveToDelayed = vi.fn<Job['moveToDelayed']>().mockResolvedValue(undefined);
      const waiting = { ...job(reply), timestamp: Date.now(), moveToDelayed } as unknown as Job;
      await expect(processor.process(waiting, 'token')).rejects.toBeInstanceOf(DelayedError);
      expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'token');
      // Another customer's echo does not wait for it.
      expect(
        await processor.process({ ...job(elsewhere), timestamp: Date.now() } as unknown as Job),
      ).toMatchObject({ stored: 1 });

      await processor.process(job(message));
      expect(await processor.process(waiting, 'token')).toMatchObject({ stored: 1 });
      const conversation = await conversationOf(customer);
      expect(await messagesOf(conversation!.id)).toMatchObject([
        { direction: 'in' },
        { direction: 'out', sender_type: 'outside' },
      ]);
    });

    it('does not wait for ever', async () => {
      const customer = newCustomer();
      await store(delivery('page', [fromCustomer(customer, { text: 'Hi' })]));
      const reply = await store(delivery('page', [echo(customer, { text: 'Hello' })]));
      const old = { ...job(reply), timestamp: Date.now() - EVENT_ORDER_MAX_WAIT_MS } as unknown;
      expect(await processor.process(old as Job)).toMatchObject({ status: 'processed', stored: 0 });
    });

    it('waits while a reply to that customer is still sending, and stores it on the last attempt', async () => {
      const customer = newCustomer();
      await run(delivery('page', [fromCustomer(customer, { text: 'Hi' })]));
      const conversation = await conversationOf(customer);
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'text', '{"type":"text","text":"On it"}', 'queued', now(), now())`,
        [uuidv7(), tenant, conversation!.id, messenger],
      );
      const id = await store(delivery('page', [echo(customer, { text: 'On it' })]));
      await expect(processor.process(job(id, 0))).rejects.toBeInstanceOf(EchoBeforeSendError);
      expect(await processor.process(job(id, 4))).toMatchObject({ stored: 1 });
    });
  });

  describe('deliveries and reads', () => {
    const sent = async (conversationId: string, channelId: string, at: Date) => {
      const id = uuidv7();
      const mid = `m_${uuidv7()}`;
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, external_id, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'text', '{"type":"text","text":"ok"}', 'sent', $5, $6, $6)`,
        [id, tenant, conversationId, channelId, mid, at],
      );
      await q(
        `INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant, channelId, mid, id, at],
      );
      return { id, mid };
    };
    const statusOf = async (id: string) =>
      (await q<{ status: string }>(`SELECT status FROM messages WHERE id = $1`, [id]))[0]!.status;

    it('Messenger: a delivery moves the listed message, a read watermark everything before it', async () => {
      const customer = newCustomer();
      await run(delivery('page', [fromCustomer(customer, { text: 'Hi' })]));
      const conversation = await conversationOf(customer);
      const first = await sent(conversation!.id, messenger, new Date(nextAt()));
      const second = await sent(conversation!.id, messenger, new Date(nextAt()));
      const later = await sent(conversation!.id, messenger, new Date(clock + 3_600_000));

      await run(
        delivery('page', [
          {
            sender: { id: customer },
            recipient: { id: PAGE },
            timestamp: nextAt(),
            delivery: { mids: [first.mid], watermark: clock },
          },
        ]),
      );
      expect(await statusOf(first.id)).toBe('delivered');
      expect(await statusOf(second.id)).toBe('sent');

      await run(
        delivery('page', [
          {
            sender: { id: customer },
            recipient: { id: PAGE },
            timestamp: nextAt(),
            read: { watermark: clock },
          },
        ]),
      );
      expect([await statusOf(first.id), await statusOf(second.id)]).toEqual(['read', 'read']);
      expect(await statusOf(later.id)).toBe('sent');
    });

    it('Instagram: a read names its message', async () => {
      const customer = newCustomer();
      await run(delivery('instagram', [fromCustomer(customer, { text: 'Hi' })]));
      const conversation = await conversationOf(customer);
      const reply = await sent(conversation!.id, instagram, new Date(nextAt()));
      await run(
        delivery('instagram', [
          {
            sender: { id: customer },
            recipient: { id: IG },
            timestamp: nextAt(),
            read: { mid: reply.mid },
          },
        ]),
      );
      expect(await statusOf(reply.id)).toBe('read');
    });
  });

  describe('AC: agents reply on Messenger and Instagram', () => {
    const queued = async (
      object: 'page' | 'instagram',
      content: Record<string, unknown> = { type: 'text', text: 'Yes, in stock' },
    ) => {
      const customer = newCustomer();
      await run(delivery(object, [fromCustomer(customer, { text: 'Hi' })]));
      const conversation = await conversationOf(customer);
      const id = uuidv7();
      const createdAt = new Date();
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', $5, $6, 'queued', now(), $7)`,
        [
          id,
          tenant,
          conversation!.id,
          conversation!.channel_id,
          content.type,
          JSON.stringify(content),
          createdAt,
        ],
      );
      return { id, createdAt, customer };
    };
    /** A job as BullMQ hands it over: what the worker stores on it is there on the next attempt. */
    const newJob = (m: { id: string; createdAt: Date }) => {
      const job = {
        id: m.id,
        name: MESSAGE_SEND_JOB,
        data: {
          tenantId: tenant,
          messageId: m.id,
          messageCreatedAt: m.createdAt.toISOString(),
        } as Record<string, unknown>,
        attemptsMade: 0,
        opts: { attempts: 5 },
        updateData: (data: Record<string, unknown>) => {
          job.data = data;
          return Promise.resolve();
        },
      };
      return job;
    };
    const process = (job: ReturnType<typeof newJob>) =>
      app.get(MessageSendProcessor).process(job as unknown as Job);
    const send = (m: { id: string; createdAt: Date }) => process(newJob(m));
    const posts = (path: string) =>
      graph.calls.filter((c) => c.method === 'POST' && c.path === path);
    const row = async (id: string) =>
      (
        await q<{ status: string; external_id: string | null; error_text: string | null }>(
          `SELECT status, external_id, error_text FROM messages WHERE id = $1`,
          [id],
        )
      )[0]!;

    it('sends text to the customer through the Page with the Page token, and records the mid', async () => {
      for (const object of ['page', 'instagram'] as const) {
        const m = await queued(object);
        graph.on('POST', `${PAGE}/messages`, {
          body: { recipient_id: m.customer, message_id: `m_out-${object}` },
        });
        expect(await send(m)).toMatchObject({ status: 'sent', externalId: `m_out-${object}` });
        const call = graph.calls.filter((c) => c.method === 'POST').at(-1)!;
        expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
        expect(call.json).toEqual({
          recipient: { id: m.customer },
          messaging_type: 'RESPONSE',
          message: { text: 'Yes, in stock' },
        });
        expect(await row(m.id)).toMatchObject({ status: 'sent', external_id: `m_out-${object}` });
      }
    });

    it('marks a refused send failed in plain words', async () => {
      const m = await queued('page');
      graph.on('POST', `${PAGE}/messages`, { status: 400, body: graphError(551, 'unavailable') });
      expect(await send(m)).toMatchObject({ status: 'failed', code: '551' });
      expect((await row(m.id)).error_text).toContain('Messenger could not deliver this message');
    });

    it('never sends twice when recording the send failed: the retry only records it', async () => {
      const m = await queued('page');
      graph.on('POST', `${PAGE}/messages`, { body: { message_id: 'm_once' } });
      const before = posts(`${PAGE}/messages`).length;
      const job = newJob(m);
      // The database goes away right after Meta accepted the message.
      const db = app.get<Database>(DATABASE);
      const original = db.withTenant;
      let reads = 0;
      db.withTenant = ((...args: Parameters<typeof original>) =>
        (reads += 1) === 1
          ? original(...args)
          : Promise.reject(new Error('connection terminated'))) as typeof original;
      try {
        await expect(process(job)).rejects.toThrow('connection terminated');
      } finally {
        db.withTenant = original;
      }
      expect((await row(m.id)).status).toBe('queued');

      job.attemptsMade = 1;
      expect(await process(job)).toEqual({ status: 'sent', externalId: 'm_once' });
      expect(await row(m.id)).toMatchObject({ status: 'sent', external_id: 'm_once' });
      expect(posts(`${PAGE}/messages`).length).toBe(before + 1);
    });

    it('keeps the order of a conversation, and a slow answer holds up no one else', async () => {
      const text = (value: string) => ({ type: 'text', text: value });
      const first = await queued('page', text('first'));
      const second = { id: uuidv7(), createdAt: new Date(first.createdAt.getTime() + 5) };
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         SELECT $1, tenant_id, conversation_id, channel_id, 'out', 'agent', 'text', $2, 'queued', now(), $3
         FROM messages WHERE id = $4`,
        [second.id, JSON.stringify(text('second')), second.createdAt, first.id],
      );
      const other = await queued('page', text('other customer'));
      const answered: string[] = [];
      graph.on('POST', `${PAGE}/messages`, (call) => {
        const sent = ((call.json as Item).message as { text: string }).text;
        answered.push(sent);
        return { body: { message_id: `m_${uuidv7()}` }, delayMs: sent === 'first' ? 800 : 0 };
      });
      const queue = new Queue(OUTBOUND_QUEUE, { connection: { url: env.REDIS_URL } });
      try {
        for (const m of [first, second, other]) {
          await queue.add(MESSAGE_SEND_JOB, newJob(m).data, { jobId: m.id, attempts: 5 });
        }
        await vi.waitFor(
          async () => {
            const states = await Promise.all(
              [first, second, other].map(async (m) => (await row(m.id)).status),
            );
            expect(states).toEqual(['sent', 'sent', 'sent']);
          },
          { timeout: 10_000, interval: 100 },
        );
      } finally {
        await queue.close();
      }
      expect(answered).toHaveLength(3);
      expect(answered.indexOf('first')).toBeLessThan(answered.indexOf('second'));
      expect(answered.at(-1)).toBe('second');
    });

    describe('a file with a text (sent as two messages)', () => {
      const file = async () => {
        const m = await queued('page', {
          type: 'image',
          media: { id: 'f', mime: 'image/png', sha256: null },
          caption: 'The maroon one',
        });
        const [{ channel_id }] = (await q<{ channel_id: string }>(
          `SELECT channel_id FROM messages WHERE id = $1`,
          [m.id],
        )) as [{ channel_id: string }];
        const key = `tenants/${tenant}/attachments/${m.id}`;
        await app.get(ObjectStorage).put(tenant, key, Buffer.from('png'), 'image/png');
        await q(
          `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, filename, status)
           VALUES ($1, $2, $3, $4, $5, 'image', 'image/png', 3, $6, 'a.png', 'ready')`,
          [uuidv7(), tenant, m.id, m.createdAt, channel_id, key],
        );
        graph.on('POST', `${PAGE}/message_attachments`, { body: { attachment_id: 'att-1' } });
        return m;
      };
      const sentMessages = () => posts(`${PAGE}/messages`).map((c) => (c.json as Item).message);
      const isFile = (m: unknown) => 'attachment' in (m as Item);

      it('sends the file, then the text', async () => {
        const m = await file();
        graph.on('POST', `${PAGE}/messages`, { body: { message_id: `m_file-${m.id}` } });
        const before = sentMessages().length;
        expect(await send(m)).toMatchObject({ status: 'sent', externalId: `m_file-${m.id}` });
        const mine = sentMessages().slice(before);
        expect(mine.map(isFile)).toEqual([true, false]);
        expect(mine[1]).toEqual({ text: 'The maroon one' });
        expect(await row(m.id)).toMatchObject({ status: 'sent', error_text: null });
      });

      it('a text that fails is retried alone, and given up with a note on the sent message', async () => {
        const m = await file();
        const before = sentMessages().length;
        const job = newJob(m);
        // The file goes through; every text meets the rate limit, which is retried.
        graph.on('POST', `${PAGE}/messages`, (call) =>
          isFile((call.json as Item).message)
            ? { body: { message_id: `m_file-${m.id}` } }
            : { status: 400, body: graphError(613, 'Calls to this api have exceeded the limit') },
        );
        for (let attempt = 0; attempt < 4; attempt++) {
          job.attemptsMade = attempt;
          await expect(process(job)).rejects.toThrow();
        }
        job.attemptsMade = 4;
        expect(await process(job)).toMatchObject({ status: 'sent' });
        expect(sentMessages().slice(before).filter(isFile)).toHaveLength(1);
        const stored = await row(m.id);
        expect(stored).toMatchObject({ status: 'sent', external_id: `m_file-${m.id}` });
        expect(stored.error_text).toContain('The file was sent, but the text with it was not.');

        // Its delivery receipt keeps the note.
        await run(
          delivery('page', [
            {
              sender: { id: m.customer },
              recipient: { id: PAGE },
              timestamp: nextAt(),
              delivery: { mids: [`m_file-${m.id}`], watermark: nextAt() },
            },
          ]),
        );
        expect(await row(m.id)).toMatchObject({
          status: 'delivered',
          error_text: stored.error_text,
        });
      });
    });
  });
});
