import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createSecretBox, sealWhatsappCredentials } from '@setubandh/channels';
import { migrate } from '@setubandh/db';
import {
  inboundMessagePayload,
  samplePng,
  sampleWav,
  startMetaSandbox,
  statusPayload,
  templateStatusPayload,
  type MetaSandbox,
  type SandboxPhone,
  type WebhookEnvelope,
} from '@setubandh/meta-sandbox';
import {
  APP_EVENTS_CHANNEL,
  CHANNELS_QUEUE,
  MEDIA_QUEUE,
  MESSAGE_SEND_JOB,
  META_EVENT_JOB,
  TEMPLATES_SYNC_JOB,
} from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import { Queue, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { ObjectStorage } from '../src/core/storage';
import { TemplatesSyncProcessor } from '../src/modules/channels';
import { attachmentKey } from '../src/modules/media';
import { MessageSendProcessor } from '../src/modules/outbound';
import { MEDIA_SWEEP_JOB, PlatformProcessor } from '../src/modules/platform';
import { MetaEventProcessor, StatusTargetMissingError } from '../src/modules/webhooks';

// M1-18: Meta deliveries become contacts, conversations, messages and stored media, exactly once.
// Real Postgres, Valkey and S3 (SeaweedFS); the fake Meta (@setubandh/meta-sandbox) serves media.
describe('inbound pipeline (M1-18)', () => {
  let app: INestApplicationContext;
  let processor: MetaEventProcessor;
  let testDb: TestDatabase;
  let sandbox: MetaSandbox;
  let phone: SandboxPhone;
  let s3: S3Client;
  let subscriber: Redis;
  let env: Record<string, string>;
  const published: Record<string, unknown>[] = [];
  const tenant = uuidv7();
  const channel = uuidv7();
  const token = 'EAAG-sandbox-token';
  let customerSeq = 0;
  let clock = Date.parse('2026-12-19T10:00:00Z');

  const newCustomer = () => {
    customerSeq += 1;
    return { waId: `9198${String(customerSeq).padStart(8, '0')}`, name: `Customer ${customerSeq}` };
  };
  const nextAt = () => (clock += 60_000);

  const text = (customer: { waId: string; name: string }, body: string, at = nextAt()) =>
    inboundMessagePayload({
      phone,
      customer,
      id: `wamid.${uuidv7()}`,
      at,
      message: { type: 'text', text: { body } },
    });

  const store = async (payload: WebhookEnvelope, tenantId: string = tenant) => {
    const id = uuidv7();
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload)
       VALUES ($1, 'meta', $2, '{}', $3)`,
      [id, tenantId, JSON.stringify(payload)],
    );
    return id;
  };
  const job = (webhookEventId: string, attemptsMade = 0) =>
    ({
      id: webhookEventId,
      name: META_EVENT_JOB,
      data: { webhookEventId },
      attemptsMade,
      opts: { attempts: 5 },
    }) as unknown as Job;
  const run = async (payload: WebhookEnvelope, tenantId: string = tenant) =>
    processor.process(job(await store(payload, tenantId)));

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);
  const conversationsOf = (waId: string) =>
    q<{ id: string; status: string; unread_count: number; last_message_preview: string }>(
      `SELECT c.id, c.status, c.unread_count, c.last_message_preview
       FROM conversations c JOIN contact_identities i ON i.contact_id = c.contact_id
       WHERE i.external_id = $1 ORDER BY c.created_at`,
      [waId],
    );
  const messagesOf = (conversationId: string) =>
    q<{ id: string; type: string; content: { text?: string }; sent_at: Date }>(
      `SELECT id, type, content, sent_at FROM messages WHERE conversation_id = $1 ORDER BY sent_at`,
      [conversationId],
    );
  const waitFor = async <T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (done(value) || Date.now() > end) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    sandbox = await startMetaSandbox({
      port: 0,
      appSecret: 'sandbox-secret',
      appId: '1234',
      hooksUrl: 'http://127.0.0.1:9', // nothing listens: these tests store deliveries directly
      stateDir: null,
    });
    phone = sandbox.state.addPhone({ displayNumber: '+91 90000 00001', verifiedName: 'Test Shop' });
    sandbox.state.data.tokens[token] = { wabaId: phone.wabaId };

    const s3Info = inject('s3');
    env = {
      ...testEnv(),
      NODE_ENV: 'test',
      // Own Valkey database: other worker tests run on the same container in parallel.
      REDIS_URL: `${inject('valkeyUrl')}/8`,
      DATABASE_URL: testDb.appUrl,
      META_GRAPH_BASE_URL: sandbox.url,
      S3_ENDPOINT: s3Info.endpoint,
      S3_BUCKET: s3Info.bucket,
      S3_ACCESS_KEY: s3Info.accessKey,
      S3_SECRET_KEY: s3Info.secretKey,
    };
    const sealed = sealWhatsappCredentials(createSecretBox(env.ENCRYPTION_KEY!), {
      accessToken: token,
      pin: '123456',
    });
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `shop-${tenant}`],
    );
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'Test Shop', $3, $4, $5)`,
      [channel, tenant, phone.phoneNumberId, JSON.stringify({ wabaId: phone.wabaId }), sealed],
    );

    subscriber = new Redis(env.REDIS_URL!);
    await subscriber.subscribe(APP_EVENTS_CHANNEL);
    subscriber.on('message', (_channel: string, message: string) => {
      const event = JSON.parse(message) as Record<string, unknown>;
      if (event.tenantId === tenant) published.push(event);
    });

    s3 = new S3Client({
      endpoint: s3Info.endpoint,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: s3Info.accessKey, secretAccessKey: s3Info.secretKey },
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    processor = app.get(MetaEventProcessor);
  }, 120_000);

  afterAll(async () => {
    subscriber?.disconnect();
    s3?.destroy();
    await app?.close();
    await sandbox?.close();
    await testDb?.drop();
  });

  it('AC: the same webhook delivered twice creates one message', async () => {
    const customer = newCustomer();
    const payload = text(customer, 'Is the blue kurta in stock?');
    expect(await run(payload)).toMatchObject({ status: 'processed', stored: 1, duplicates: 0 });
    expect(await run(payload)).toMatchObject({ status: 'processed', stored: 0, duplicates: 1 });

    const [conversation, ...others] = await conversationsOf(customer.waId);
    expect(others).toHaveLength(0);
    expect(conversation).toMatchObject({
      status: 'open',
      unread_count: 1,
      last_message_preview: 'Is the blue kurta in stock?',
    });
    expect(await messagesOf(conversation!.id)).toHaveLength(1);
    const [contact] = await q<{ name: string; phone_e164: string; n: number }>(
      `SELECT c.name, c.phone_e164, (SELECT count(*)::int FROM contacts WHERE phone_e164 = c.phone_e164) AS n
       FROM contacts c WHERE c.phone_e164 = $1`,
      [`+${customer.waId}`],
    );
    expect(contact).toEqual({ name: customer.name, phone_e164: `+${customer.waId}`, n: 1 });
  });

  it('creates one contact and one conversation for concurrent messages from a new customer', async () => {
    const customer = newCustomer();
    const results = await Promise.all([
      run(text(customer, 'Hello')),
      run(text(customer, 'Are you open today?')),
      run(text(customer, 'Thanks')),
    ]);
    expect(results.every((r) => r.status === 'processed')).toBe(true);
    const conversations = await conversationsOf(customer.waId);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.unread_count).toBe(3);
    expect(await messagesOf(conversations[0]!.id)).toHaveLength(3);
  });

  it('orders by Meta timestamp, keeps the newest preview, and skips reactions in the unread count', async () => {
    const customer = newCustomer();
    const first = clock + 60_000;
    const second = clock + 120_000;
    clock += 180_000;
    await run(text(customer, 'second', second));
    await run(text(customer, 'first', first)); // delivered late
    const [conversation] = await conversationsOf(customer.waId);
    expect(conversation!.last_message_preview).toBe('second');
    expect((await messagesOf(conversation!.id)).map((m) => m.content.text)).toEqual([
      'first',
      'second',
    ]);
    await run(
      inboundMessagePayload({
        phone,
        customer,
        id: `wamid.${uuidv7()}`,
        at: nextAt(),
        message: { type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } },
      }),
    );
    const [after] = await conversationsOf(customer.waId);
    expect(after).toMatchObject({ unread_count: 2, last_message_preview: 'Reacted 👍' });
  });

  it('AC: a new message reopens the resolved conversation, keeps its assignee and edited name (M1-23)', async () => {
    const customer = newCustomer();
    await run(text(customer, 'Order 1'));
    const [old] = await conversationsOf(customer.waId);
    const userId = uuidv7();
    const membershipId = uuidv7();
    await q(`INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'Asha', 'x')`, [
      userId,
      `asha-${userId}@test.dev`,
    ]);
    await q(`INSERT INTO memberships (id, user_id, tenant_id, role) VALUES ($1, $2, $3, 'agent')`, [
      membershipId,
      userId,
      tenant,
    ]);
    await q(
      `UPDATE conversations SET status = 'resolved', resolved_at = now(), assignee_membership_id = $2
       WHERE id = $1`,
      [old!.id, membershipId],
    );
    await q(`UPDATE contacts SET name = 'Riya (VIP)', name_edited = true WHERE phone_e164 = $1`, [
      `+${customer.waId}`,
    ]);
    await run(text({ ...customer, name: 'Riya S' }, 'Order 2'));
    const conversations = await conversationsOf(customer.waId);
    expect(conversations.map((c) => [c.id, c.status])).toEqual([[old!.id, 'open']]);
    const [row] = await q<{ assignee_membership_id: string | null; resolved_at: Date | null }>(
      `SELECT assignee_membership_id, resolved_at FROM conversations WHERE id = $1`,
      [old!.id],
    );
    expect(row).toEqual({ assignee_membership_id: membershipId, resolved_at: null });
    // The thread reads: Order 1, "Reopened" (system), Order 2.
    const thread = await messagesOf(old!.id);
    expect(thread.map((m) => m.type)).toEqual(['text', 'system', 'text']);
    expect(thread[1]!.content).toEqual({
      type: 'system',
      event: 'reopened',
      actorName: null,
      assigneeName: null,
    });
    const [contact] = await q<{ name: string }>(`SELECT name FROM contacts WHERE phone_e164 = $1`, [
      `+${customer.waId}`,
    ]);
    expect(contact!.name).toBe('Riya (VIP)');
    const [identity] = await q<{ profile: { name: string } }>(
      `SELECT profile FROM contact_identities WHERE external_id = $1`,
      [customer.waId],
    );
    expect(identity!.profile.name).toBe('Riya S');
  });

  it('a reopening message whose Meta time is before the resolve still reads after it (M1-23)', async () => {
    // Meta's timestamps are whole seconds: a message received just after a resolve can carry an
    // earlier time. The thread must still read "resolved, reopened, message".
    const customer = newCustomer();
    const firstAt = nextAt();
    await run(text(customer, 'Order 1', firstAt));
    const [conversation] = await conversationsOf(customer.waId);
    const resolvedAt = new Date(firstAt + 30_500);
    await q(`UPDATE conversations SET status = 'resolved', resolved_at = $2 WHERE id = $1`, [
      conversation!.id,
      resolvedAt,
    ]);
    await q(
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type,
         content, sent_at)
       SELECT $1, tenant_id, id, channel_id, 'out', 'system', 'system', $2, $3 FROM conversations
       WHERE id = $4`,
      [
        uuidv7(),
        { type: 'system', event: 'resolved', actorName: 'Asha', assigneeName: null },
        resolvedAt,
        conversation!.id,
      ],
    );
    const wrote = firstAt + 30_000;
    await run(text(customer, 'Order 2', wrote));

    const thread = await messagesOf(conversation!.id);
    expect(
      thread.map((m) =>
        m.type === 'system' ? (m.content as { event: string }).event : m.content.text,
      ),
    ).toEqual(['Order 1', 'resolved', 'reopened', 'Order 2']);
    // The 24-hour window still runs from Meta's time.
    const [row] = await q<{ window_expires_at: Date; last_inbound_at: Date }>(
      `SELECT window_expires_at, last_inbound_at FROM conversations WHERE id = $1`,
      [conversation!.id],
    );
    expect(row!.last_inbound_at.getTime()).toBe(wrote);
    expect(row!.window_expires_at.getTime()).toBe(wrote + 24 * 60 * 60 * 1000);
  });

  it('a reaction on a resolved conversation lands there without reopening it (M1-23)', async () => {
    const customer = newCustomer();
    await run(text(customer, 'Thanks!'));
    const [old] = await conversationsOf(customer.waId);
    await q(`UPDATE conversations SET status = 'resolved', resolved_at = now() WHERE id = $1`, [
      old!.id,
    ]);
    await run(
      inboundMessagePayload({
        phone,
        customer,
        id: `wamid.${uuidv7()}`,
        at: nextAt(),
        message: { type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } },
      }),
    );
    const conversations = await conversationsOf(customer.waId);
    expect(conversations.map((c) => [c.id, c.status])).toEqual([[old!.id, 'resolved']]);
    expect((await messagesOf(old!.id)).map((m) => m.type)).toEqual(['text', 'reaction']);
  });

  it('publishes message.received with ids only after the commit', async () => {
    const customer = newCustomer();
    await run(text(customer, 'Ping'));
    const [conversation] = await conversationsOf(customer.waId);
    const [message] = await messagesOf(conversation!.id);
    const event = await waitFor(
      () => Promise.resolve(published.find((e) => e.messageId === message!.id)),
      Boolean,
    );
    expect(event).toEqual({
      type: 'message.received',
      tenantId: tenant,
      conversationId: conversation!.id,
      messageId: message!.id,
    });
  });

  describe('statuses', () => {
    const outbound = async (externalId: string, status: string | null = 'queued') => {
      const customer = newCustomer();
      await run(text(customer, 'Need help'));
      const [conversation] = await conversationsOf(customer.waId);
      const id = uuidv7();
      const createdAt = new Date();
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, external_id, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'text', '{"type":"text","text":"Yes"}', $5, $6, now(), $7)`,
        [id, tenant, conversation!.id, channel, externalId, status, createdAt],
      );
      await q(
        `INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant, channel, externalId, id, createdAt],
      );
      return { id, recipient: customer.waId };
    };
    const statusOf = async (id: string) =>
      (
        await q<{ status: string; error_code: string | null }>(
          `SELECT status, error_code FROM messages WHERE id = $1`,
          [id],
        )
      )[0]!;
    const eventRow = async (id: string) =>
      (
        await q<{ processed_at: Date | null; error: string | null }>(
          `SELECT processed_at, error FROM webhook_events WHERE id = $1`,
          [id],
        )
      )[0]!;
    const status = (messageId: string, recipient: string, s: 'sent' | 'delivered' | 'read') =>
      statusPayload({ phone, messageId, recipient, status: s, at: nextAt() });

    it('AC: a status arriving before its message is applied once the message exists', async () => {
      const externalId = `wamid.${uuidv7()}`;
      const eventId = await store(status(externalId, '919800000000', 'delivered'));
      await expect(processor.process(job(eventId, 0))).rejects.toBeInstanceOf(
        StatusTargetMissingError,
      );
      expect((await eventRow(eventId)).processed_at).toBeNull();

      const message = await outbound(externalId);
      expect(await processor.process(job(eventId, 1))).toMatchObject({
        status: 'processed',
        statuses: 1,
      });
      expect(await statusOf(message.id)).toMatchObject({ status: 'delivered' });
      expect(await eventRow(eventId)).toMatchObject({ error: null });
    });

    it('only moves forward, and records failed with the mapped error', async () => {
      const externalId = `wamid.${uuidv7()}`;
      const message = await outbound(externalId);
      await run(status(externalId, message.recipient, 'read'));
      await run(status(externalId, message.recipient, 'delivered')); // late
      expect(await statusOf(message.id)).toMatchObject({ status: 'read' });
      // Ticks move live (M1-21): one event per applied status, none for the late one.
      const moves = await waitFor(
        () => Promise.resolve(published.filter((e) => e.messageId === message.id)),
        (events) => events.length >= 1,
      );
      expect(moves).toEqual([
        {
          type: 'message.status',
          tenantId: tenant,
          conversationId: expect.any(String),
          messageId: message.id,
          status: 'read',
        },
      ]);

      const failing = `wamid.${uuidv7()}`;
      const other = await outbound(failing, 'sent');
      await run(
        statusPayload({
          phone,
          messageId: failing,
          recipient: other.recipient,
          status: 'failed',
          at: nextAt(),
          error: { code: 131047, title: 'Re-engagement message' },
        }),
      );
      expect(await statusOf(other.id)).toEqual({ status: 'failed', error_code: '131047' });
    });

    it('marks a status for a message that never arrives status_target_missing on the last attempt', async () => {
      const eventId = await store(status(`wamid.${uuidv7()}`, '919800000000', 'sent'));
      expect(await processor.process(job(eventId, 4))).toMatchObject({
        status: 'processed',
        error: 'status_target_missing',
      });
      expect(await eventRow(eventId)).toMatchObject({ error: 'status_target_missing' });
      expect((await eventRow(eventId)).processed_at).not.toBeNull();
    });
  });

  describe('media', () => {
    const attachmentsOf = (waId: string) =>
      q<{
        id: string;
        kind: string;
        status: string;
        mime: string;
        size_bytes: string | null;
        storage_key: string | null;
      }>(
        `SELECT a.id, a.kind, a.status, a.mime, a.size_bytes, a.storage_key
         FROM attachments a JOIN messages m ON m.id = a.message_id
         JOIN conversations c ON c.id = m.conversation_id
         JOIN contact_identities i ON i.contact_id = c.contact_id
         WHERE i.external_id = $1`,
        [waId],
      );
    const objectBytes = async (key: string) => {
      const out = await s3.send(new GetObjectCommand({ Bucket: inject('s3').bucket, Key: key }));
      return {
        bytes: Buffer.from(await out.Body!.transformToByteArray()),
        mime: out.ContentType,
      };
    };

    it('AC: images and voice notes are copied into object storage under the workspace prefix', async () => {
      const customer = newCustomer();
      const png = samplePng(7);
      const wav = sampleWav();
      const image = sandbox.state.addMedia(png, 'image/png', null);
      const voice = sandbox.state.addMedia(wav, 'audio/wav', null);
      await run(
        inboundMessagePayload({
          phone,
          customer,
          id: `wamid.${uuidv7()}`,
          at: nextAt(),
          message: {
            type: 'image',
            image: {
              id: image.id,
              mime_type: image.mime,
              sha256: image.sha256,
              caption: 'This one',
            },
          },
        }),
      );
      await run(
        inboundMessagePayload({
          phone,
          customer,
          id: `wamid.${uuidv7()}`,
          at: nextAt(),
          message: {
            type: 'audio',
            audio: { id: voice.id, mime_type: voice.mime, sha256: voice.sha256, voice: true },
          },
        }),
      );

      const rows = await waitFor(
        () => attachmentsOf(customer.waId),
        (r) => r.length === 2 && r.every((a) => a.status !== 'pending'),
      );
      expect(rows.map((a) => [a.kind, a.status]).sort()).toEqual([
        ['audio', 'ready'],
        ['image', 'ready'],
      ]);
      const mediaQueue = new Queue(MEDIA_QUEUE, { connection: { url: env.REDIS_URL } });
      try {
        for (const row of rows) {
          // Stored on the first attempt: no retry hid a failure.
          expect((await mediaQueue.getJob(row.id))?.attemptsMade).toBe(1);
        }
      } finally {
        await mediaQueue.close();
      }
      for (const row of rows) {
        expect(row.storage_key).toBe(attachmentKey(tenant, row.id));
        const stored = await objectBytes(row.storage_key!);
        const expected = row.kind === 'image' ? png : wav;
        expect(stored.bytes.equals(expected)).toBe(true);
        expect(stored.mime).toBe(row.kind === 'image' ? 'image/png' : 'audio/wav');
        expect(Number(row.size_bytes)).toBe(expected.length);
      }
      const [conversation] = await conversationsOf(customer.waId);
      expect(conversation!.last_message_preview).toBe('Voice message');
    });

    it('marks the attachment failed when Meta no longer has the media', async () => {
      const customer = newCustomer();
      await run(
        inboundMessagePayload({
          phone,
          customer,
          id: `wamid.${uuidv7()}`,
          at: nextAt(),
          message: { type: 'image', image: { id: '999000999', mime_type: 'image/jpeg' } },
        }),
      );
      const rows = await waitFor(
        () => attachmentsOf(customer.waId),
        (r) => r[0]?.status === 'failed',
      );
      expect(rows[0]).toMatchObject({ status: 'failed', storage_key: null });
    });

    it('re-queues an attachment left pending when its job was never queued', async () => {
      const png = samplePng(11);
      const media = sandbox.state.addMedia(png, 'image/png', null);
      const id = uuidv7();
      // As if Valkey failed right after the commit: the row exists, no job does.
      await q(
        `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, external_media_id, created_at)
         VALUES ($1, $2, $3, now(), $4, 'image', 'image/png', $5, now() - interval '1 hour')`,
        [id, tenant, uuidv7(), channel, media.id],
      );
      const platform = app.get(PlatformProcessor);
      const sweep = () =>
        platform.process({ id: 'sweep', name: MEDIA_SWEEP_JOB, data: {} } as unknown as Job);
      expect(await sweep()).toMatchObject({ queued: 1 });
      const [row] = await waitFor(
        () =>
          q<{ status: string; storage_key: string | null }>(
            `SELECT status, storage_key FROM attachments WHERE id = $1`,
            [id],
          ),
        (r) => r[0]?.status !== 'pending',
      );
      expect(row).toEqual({ status: 'ready', storage_key: attachmentKey(tenant, id) });
      expect((await objectBytes(row!.storage_key!)).bytes.equals(png)).toBe(true);
      // Nothing left to sweep.
      expect(await sweep()).toMatchObject({ found: 0, queued: 0 });
    });
  });

  describe('outbound send (M1-21)', () => {
    let sender: MessageSendProcessor;
    beforeAll(() => {
      sender = app.get(MessageSendProcessor);
    });

    const queued = async (
      content: Record<string, unknown> = { type: 'text', text: 'Yes, it is in stock' },
      file?: { key: string; mime: string; filename: string; bytes: Buffer },
    ) => {
      const customer = newCustomer();
      await run(text(customer, 'Do you have it?'));
      const [conversation] = await conversationsOf(customer.waId);
      const id = uuidv7();
      const createdAt = new Date();
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', $5, $6, 'queued', now(), $7)`,
        [id, tenant, conversation!.id, channel, content.type, JSON.stringify(content), createdAt],
      );
      if (file) {
        await app.get(ObjectStorage).put(tenant, file.key, file.bytes, file.mime);
        await q(
          `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, filename, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ready')`,
          [
            uuidv7(),
            tenant,
            id,
            createdAt,
            channel,
            content.type,
            file.mime,
            file.bytes.byteLength,
            file.key,
            file.filename,
          ],
        );
      }
      return { id, createdAt, conversationId: conversation!.id, waId: customer.waId };
    };
    const sendJob = (m: { id: string; createdAt: Date }, attemptsMade = 0) =>
      ({
        id: m.id,
        name: MESSAGE_SEND_JOB,
        data: { tenantId: tenant, messageId: m.id, messageCreatedAt: m.createdAt.toISOString() },
        attemptsMade,
        opts: { attempts: 5 },
      }) as unknown as Job;
    const row = async (id: string) =>
      (
        await q<{
          status: string;
          external_id: string | null;
          error_code: string | null;
          error_text: string | null;
        }>(`SELECT status, external_id, error_code, error_text FROM messages WHERE id = $1`, [id])
      )[0]!;

    it('AC (M1-30): a send queued before the workspace was suspended fails and is not sent', async () => {
      const m = await queued();
      const before = sandbox.state.data.messages.length;
      await q(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [tenant]);
      try {
        const outcome = await sender.process(sendJob(m));
        expect(outcome).toMatchObject({ status: 'failed' });
      } finally {
        await q(`UPDATE tenants SET status = 'active' WHERE id = $1`, [tenant]);
      }
      expect(await row(m.id)).toMatchObject({
        status: 'failed',
        error_code: 'workspace_suspended',
        external_id: null,
      });
      expect(sandbox.state.data.messages.length).toBe(before);
    });

    it('AC: a reply reaches the customer, records the WhatsApp id and ticks to sent', async () => {
      const m = await queued();
      const outcome = await sender.process(sendJob(m));
      expect(outcome).toMatchObject({
        status: 'sent',
        externalId: expect.stringMatching(/^wamid\./),
      });
      const after = await row(m.id);
      expect(after).toMatchObject({ status: 'sent', error_code: null });
      // The fake Meta holds the message, addressed to the customer.
      const delivered = sandbox.state.data.messages.find((x) => x.id === after.external_id);
      expect(delivered).toMatchObject({
        direction: 'out',
        customer: m.waId,
        text: 'Yes, it is in stock',
      });
      const [link] = await q<{ message_id: string }>(
        `SELECT message_id FROM message_external_ids WHERE external_id = $1`,
        [after.external_id],
      );
      expect(link!.message_id).toBe(m.id);
      const event = await waitFor(
        () => Promise.resolve(published.find((e) => e.messageId === m.id && e.status === 'sent')),
        Boolean,
      );
      expect(event).toEqual({
        type: 'message.status',
        tenantId: tenant,
        conversationId: m.conversationId,
        messageId: m.id,
        status: 'sent',
      });

      // Meta's status webhooks then move it on: delivered, read.
      for (const s of ['delivered', 'read'] as const) {
        await run(
          statusPayload({
            phone,
            messageId: after.external_id!,
            recipient: m.waId,
            status: s,
            at: nextAt(),
          }),
        );
        expect((await row(m.id)).status).toBe(s);
      }
    });

    it('is idempotent: a job run twice sends once', async () => {
      const m = await queued();
      const before = sandbox.state.data.messages.length;
      await sender.process(sendJob(m));
      expect(await sender.process(sendJob(m, 1))).toEqual({
        status: 'skipped',
        reason: 'not_queued',
      });
      expect(sandbox.state.data.messages.length).toBe(before + 1);
    });

    it('uploads an attached file to Meta and sends it with its caption and filename', async () => {
      const bytes = samplePng(3);
      const m = await queued(
        {
          type: 'document',
          media: { id: uuidv7() },
          filename: 'invoice.png',
          caption: 'Your invoice',
        },
        {
          key: `tenants/${tenant}/uploads/${uuidv7()}`,
          mime: 'image/png',
          filename: 'invoice.png',
          bytes,
        },
      );
      expect(await sender.process(sendJob(m))).toMatchObject({ status: 'sent' });
      const { external_id } = await row(m.id);
      const sent = sandbox.state.data.messages.find((x) => x.id === external_id)!;
      expect(sent).toMatchObject({ type: 'document', text: 'Your invoice' });
      expect(sent.raw).toMatchObject({
        document: { filename: 'invoice.png', caption: 'Your invoice' },
      });
      const media = sandbox.state.media(sent.mediaId!);
      expect(media?.size).toBe(bytes.byteLength);
    });

    it('AC: a refused send is marked failed with the reason, at once when retrying cannot help', async () => {
      const m = await queued();
      sandbox.state.data.failNextSendCode = 131047;
      expect(await sender.process(sendJob(m))).toEqual({ status: 'failed', code: '131047' });
      const after = await row(m.id);
      expect(after.status).toBe('failed');
      expect(after.error_code).toBe('131047');
      expect(after.error_text).toMatch(/24 hours/);
      await waitFor(
        () => Promise.resolve(published.find((e) => e.messageId === m.id && e.status === 'failed')),
        Boolean,
      );
    });

    it('retries a rate-limited send, then fails it on the last attempt', async () => {
      const m = await queued();
      sandbox.state.data.failNextSendCode = 131056;
      await expect(sender.process(sendJob(m, 0))).rejects.toThrow();
      expect((await row(m.id)).status).toBe('queued');
      sandbox.state.data.failNextSendCode = 131056;
      expect(await sender.process(sendJob(m, 4))).toEqual({ status: 'failed', code: '131056' });
    });

    it('fails without calling Meta when the channel is disconnected', async () => {
      const m = await queued();
      const before = sandbox.state.data.messages.length;
      await q(`UPDATE channels SET status = 'disconnected' WHERE id = $1`, [channel]);
      try {
        expect(await sender.process(sendJob(m))).toEqual({
          status: 'failed',
          code: 'channel_disconnected',
        });
      } finally {
        await q(`UPDATE channels SET status = 'connected' WHERE id = $1`, [channel]);
      }
      expect(sandbox.state.data.messages.length).toBe(before);
    });

    it('skips a job whose message is gone, and refuses a malformed job', async () => {
      expect(await sender.process(sendJob({ id: uuidv7(), createdAt: new Date() }))).toEqual({
        status: 'skipped',
        reason: 'missing',
      });
      await expect(
        sender.process({
          id: 'x',
          name: MESSAGE_SEND_JOB,
          data: { tenantId: 'nope' },
        } as unknown as Job),
      ).rejects.toThrow(/Invalid message.send job/);
    });
  });

  describe('templates (M1-22)', () => {
    const syncJob = () =>
      ({
        id: `templates-${channel}`,
        name: TEMPLATES_SYNC_JOB,
        data: { tenantId: tenant, channelId: channel },
        attemptsMade: 0,
        opts: { attempts: 5 },
      }) as unknown as Job;
    const templates = () =>
      q<{ name: string; language: string; status: string; rejected_reason: string | null }>(
        `SELECT name, language, status, rejected_reason FROM wa_templates WHERE channel_id = $1 ORDER BY name`,
        [channel],
      );

    it('syncs the WABA templates: new ones are added, changed ones updated, missing ones DELETED', async () => {
      const sync = app.get(TemplatesSyncProcessor);
      await q(
        `INSERT INTO wa_templates (id, tenant_id, channel_id, name, language, status, components)
         VALUES ($1, $2, $3, 'old_promo', 'en', 'APPROVED', '[]')`,
        [uuidv7(), tenant, channel],
      );
      expect(await sync.process(syncJob())).toEqual({ status: 'synced', templates: 3, removed: 1 });
      expect(await templates()).toEqual([
        { name: 'festive_offer', language: 'en', status: 'PENDING', rejected_reason: null },
        { name: 'hello_world', language: 'en_US', status: 'APPROVED', rejected_reason: null },
        { name: 'old_promo', language: 'en', status: 'DELETED', rejected_reason: null },
        { name: 'order_update', language: 'en', status: 'APPROVED', rejected_reason: null },
      ]);
      // Running it again changes nothing.
      expect(await sync.process(syncJob())).toEqual({ status: 'synced', templates: 3, removed: 0 });
    });

    it('AC: a template status webhook updates the template and queues one sync for its channel', async () => {
      const festive = sandbox.state.data.templates.find((t) => t.name === 'festive_offer')!;
      const syncs = new Queue(CHANNELS_QUEUE, { connection: { url: env.REDIS_URL } });
      // Meta's own list says the same as the webhook, so the sync this queues (which the worker
      // in this app may run at once) keeps the rejection.
      festive.status = 'REJECTED';
      festive.rejectedReason = 'INVALID_FORMAT';
      try {
        await syncs.obliterate({ force: true }).catch(() => undefined);
        await run(
          templateStatusPayload({
            wabaId: phone.wabaId,
            templateId: festive.id,
            name: 'festive_offer',
            language: 'en',
            event: 'REJECTED',
            reason: 'INVALID_FORMAT',
          }),
        );
        const rejected = (await templates()).find((t) => t.name === 'festive_offer');
        expect(rejected).toMatchObject({ status: 'REJECTED', rejected_reason: 'INVALID_FORMAT' });
        const queued = await syncs.getJob(`templates-${channel}`);
        // The worker in this app may already have run it and removed the job.
        if (queued) expect(queued.data).toEqual({ tenantId: tenant, channelId: channel });
      } finally {
        festive.status = 'PENDING';
        festive.rejectedReason = null;
        await syncs.close();
      }
    });

    it('ignores a template update for a WABA that is not connected', async () => {
      const before = await templates();
      await run(
        templateStatusPayload({
          wabaId: '999999999',
          templateId: '1',
          name: 'order_update',
          language: 'en',
          event: 'PAUSED',
        }),
      );
      expect(await templates()).toEqual(before);
    });

    it('AC: sends a template with its variables and ticks it to sent', async () => {
      const sender = app.get(MessageSendProcessor);
      await app.get(TemplatesSyncProcessor).process(syncJob());
      const customer = newCustomer();
      await run(text(customer, 'Order status?'));
      const [conversation] = await conversationsOf(customer.waId);
      const id = uuidv7();
      const createdAt = new Date();
      const content = {
        type: 'template',
        name: 'order_update',
        language: 'en',
        text: 'Hi Riya, your order A-104 is on its way.',
        variables: ['Riya', 'A-104'],
      };
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'template', $5, 'queued', now(), $6)`,
        [id, tenant, conversation!.id, channel, JSON.stringify(content), createdAt],
      );
      const job = {
        id,
        name: MESSAGE_SEND_JOB,
        data: { tenantId: tenant, messageId: id, messageCreatedAt: createdAt.toISOString() },
        attemptsMade: 0,
        opts: { attempts: 5 },
      } as unknown as Job;
      expect(await sender.process(job)).toMatchObject({ status: 'sent' });
      const [after] = await q<{ status: string; external_id: string }>(
        `SELECT status, external_id FROM messages WHERE id = $1`,
        [id],
      );
      expect(after!.status).toBe('sent');
      const sent = sandbox.state.data.messages.find((m) => m.id === after!.external_id)!;
      expect(sent.raw).toMatchObject({
        type: 'template',
        template: {
          name: 'order_update',
          language: { code: 'en' },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: 'Riya' },
                { type: 'text', text: 'A-104' },
              ],
            },
          ],
        },
      });
    });

    it('fails a template that is no longer approved, without calling Meta', async () => {
      const sender = app.get(MessageSendProcessor);
      const customer = newCustomer();
      await run(text(customer, 'Hello'));
      const [conversation] = await conversationsOf(customer.waId);
      const id = uuidv7();
      const createdAt = new Date();
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'template', $5, 'queued', now(), $6)`,
        [
          id,
          tenant,
          conversation!.id,
          channel,
          JSON.stringify({
            type: 'template',
            name: 'gone',
            language: 'en',
            text: 'x',
            variables: [],
          }),
          createdAt,
        ],
      );
      const before = sandbox.state.data.messages.length;
      expect(
        await sender.process({
          id,
          name: MESSAGE_SEND_JOB,
          data: { tenantId: tenant, messageId: id, messageCreatedAt: createdAt.toISOString() },
          attemptsMade: 0,
          opts: { attempts: 5 },
        } as unknown as Job),
      ).toEqual({ status: 'failed', code: 'template_unavailable' });
      expect(sandbox.state.data.messages.length).toBe(before);
    });
  });

  describe('replay (M1-30)', () => {
    const replayJob = (webhookEventId: string) =>
      ({
        id: `replay-${webhookEventId}-${Date.now()}`,
        name: META_EVENT_JOB,
        data: { webhookEventId, replay: true },
        attemptsMade: 0,
        opts: { attempts: 5 },
      }) as unknown as Job;

    it('AC: replaying a processed message event twice leaves one message', async () => {
      const customer = newCustomer();
      const id = await store(text(customer, 'Replay me'));
      expect(await processor.process(job(id))).toMatchObject({ stored: 1 });
      // Without replay the event is skipped; with it the event runs again and stores nothing new.
      expect(await processor.process(job(id))).toEqual({ status: 'already_processed' });
      for (let i = 0; i < 2; i += 1) {
        expect(await processor.process(replayJob(id))).toMatchObject({
          status: 'processed',
          stored: 0,
          duplicates: 1,
        });
      }
      const [conversation] = await conversationsOf(customer.waId);
      expect(await messagesOf(conversation!.id)).toHaveLength(1);
    });

    it('AC: replaying an unrouted event after its route exists delivers it once', async () => {
      const customer = newCustomer();
      const id = uuidv7();
      await q(
        `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload)
         VALUES ($1, 'meta', NULL, $2, $3)`,
        [
          id,
          JSON.stringify({ wa_phone_number: [phone.phoneNumberId] }),
          JSON.stringify(text(customer, 'Before you connected')),
        ],
      );
      expect(await processor.process(job(id))).toEqual({ status: 'processed', routed: false });
      // Still unrouted: replaying changes nothing.
      expect(await processor.process(replayJob(id))).toEqual({
        status: 'processed',
        routed: false,
      });
      expect(await conversationsOf(customer.waId)).toHaveLength(0);

      await q(
        `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
         VALUES ($1, 'wa_phone_number', $2, $3, $4)`,
        [uuidv7(), phone.phoneNumberId, tenant, channel],
      );
      try {
        expect(await processor.process(replayJob(id))).toMatchObject({ routed: true, stored: 1 });
        expect(await processor.process(replayJob(id))).toMatchObject({ stored: 0, duplicates: 1 });
        const [event] = await q<{ tenant_id: string; error: string | null }>(
          `SELECT tenant_id, error FROM webhook_events WHERE id = $1`,
          [id],
        );
        expect(event).toEqual({ tenant_id: tenant, error: null });
        const [conversation] = await conversationsOf(customer.waId);
        expect(await messagesOf(conversation!.id)).toHaveLength(1);
      } finally {
        await q(`DELETE FROM channel_routes WHERE external_id = $1`, [phone.phoneNumberId]);
      }
    });
  });

  it('AC: a suspended workspace still stores inbound messages', async () => {
    await q(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [tenant]);
    try {
      const customer = newCustomer();
      expect(await run(text(customer, 'Still there?'))).toMatchObject({ stored: 1 });
      expect(await conversationsOf(customer.waId)).toHaveLength(1);
    } finally {
      await q(`UPDATE tenants SET status = 'active' WHERE id = $1`, [tenant]);
    }
  });
});
