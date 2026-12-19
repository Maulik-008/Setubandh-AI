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
  type MetaSandbox,
  type SandboxPhone,
  type WebhookEnvelope,
} from '@setubandh/meta-sandbox';
import { APP_EVENTS_CHANNEL, MEDIA_QUEUE, META_EVENT_JOB } from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import { Queue, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { attachmentKey } from '../src/modules/media';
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

  it('starts a new conversation when the only one is resolved, and keeps an edited name', async () => {
    const customer = newCustomer();
    await run(text(customer, 'Order 1'));
    const [old] = await conversationsOf(customer.waId);
    await q(`UPDATE conversations SET status = 'resolved', resolved_at = now() WHERE id = $1`, [
      old!.id,
    ]);
    await q(`UPDATE contacts SET name = 'Riya (VIP)', name_edited = true WHERE phone_e164 = $1`, [
      `+${customer.waId}`,
    ]);
    await run(text({ ...customer, name: 'Riya S' }, 'Order 2'));
    const conversations = await conversationsOf(customer.waId);
    expect(conversations.map((c) => c.status)).toEqual(['resolved', 'open']);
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
