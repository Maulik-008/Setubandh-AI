import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@setubandh/db';
import {
  APP_EVENTS_CHANNEL,
  META_EVENT_JOB,
  META_QUEUE,
  MESSAGE_SEND_JOB,
  OUTBOUND_QUEUE,
} from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import { Queue, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { RecoveryService, WEBHOOKS_SWEEP_FAILED_EVERY_MS } from '../src/modules/platform';
import { MetaEventProcessor } from '../src/modules/webhooks';

// Production readiness review: what a crash, an outage or an odd delivery leaves behind is
// repaired. Real Postgres and Valkey; the queues are read from outside the app.
describe('recovery (production readiness)', () => {
  let app: INestApplicationContext;
  let testDb: TestDatabase;
  let service: RecoveryService;
  let metaQueue: Queue;
  let outboundQueue: Queue;
  let valkey: Redis;
  const published: { type: string; messageId?: string; status?: string }[] = [];

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);

  /** A workspace with one WhatsApp number, routed by its number (and its account when given). */
  const newWorkspace = async (wabaId?: string) => {
    const tenant = uuidv7();
    const channel = uuidv7();
    const phoneId = `ph-${tenant}`;
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `shop-${tenant}`],
    );
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'WA', $3, '{}', 'x')`,
      [channel, tenant, phoneId],
    );
    const routes: [string, string][] = [['wa_phone_number', phoneId]];
    if (wabaId) routes.push(['wa_business_account', wabaId]);
    for (const [type, id] of routes) {
      await q(
        `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [uuidv7(), type, id, tenant, channel],
      );
    }
    return { tenant, channel, phoneId };
  };

  const messageChange = (phoneId: string, wamid: string, text: string) => ({
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '911234567890', phone_number_id: phoneId },
      contacts: [{ profile: { name: 'Riya' }, wa_id: '919800000001' }],
      messages: [
        {
          from: '919800000001',
          id: wamid,
          timestamp: `${Math.floor(Date.now() / 1000)}`,
          type: 'text',
          text: { body: text },
        },
      ],
    },
  });
  const insertEvent = async (
    payload: object,
    options: { ids?: object; tenant?: string; ageSeconds?: number } = {},
  ) => {
    const id = uuidv7();
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload, created_at)
       VALUES ($1, 'meta', $2, $3, $4, now() - make_interval(secs => $5))`,
      [
        id,
        options.tenant ?? null,
        JSON.stringify(options.ids ?? {}),
        JSON.stringify(payload),
        options.ageSeconds ?? 0,
      ],
    );
    return id;
  };
  const eventRow = async (id: string) =>
    (
      await q<{ processed_at: Date | null; error: string | null; tenant_id: string | null }>(
        'SELECT processed_at, error, tenant_id FROM webhook_events WHERE id = $1',
        [id],
      )
    )[0];
  const texts = async (tenant: string) =>
    (
      await q<{ text: string }>(
        `SELECT content->>'text' AS text FROM messages WHERE tenant_id = $1 ORDER BY sent_at, id`,
        [tenant],
      )
    ).map((r) => r.text);

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    const env = {
      ...testEnv(),
      NODE_ENV: 'test',
      REDIS_URL: `${inject('valkeyUrl')}/12`,
      DATABASE_URL: testDb.appUrl,
    };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    service = app.get(RecoveryService);
    const connection = { url: env.REDIS_URL };
    metaQueue = new Queue(META_QUEUE, { connection });
    outboundQueue = new Queue(OUTBOUND_QUEUE, { connection });
    valkey = new Redis(env.REDIS_URL);
    valkey.on('message', (_channel, raw) => published.push(JSON.parse(raw) as never));
    await valkey.subscribe(APP_EVENTS_CHANNEL);
  }, 120_000);

  afterAll(async () => {
    valkey?.disconnect();
    await metaQueue?.close();
    await outboundQueue?.close();
    await app?.close();
    await testDb?.drop();
  });

  beforeEach(() => {
    published.length = 0;
  });

  describe('a delivery that covers several workspaces', () => {
    const process = (id: string, attemptsMade = 0) =>
      app.get(MetaEventProcessor).process({
        id,
        name: META_EVENT_JOB,
        data: { webhookEventId: id },
        attemptsMade,
        opts: { attempts: 5 },
      } as unknown as Job);

    it('gives each workspace its own messages, and only those', async () => {
      const waba = `waba-${uuidv7()}`;
      const a = await newWorkspace(waba);
      const b = await newWorkspace();
      const id = await insertEvent(
        {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: waba,
              changes: [
                messageChange(a.phoneId, `wamid.${uuidv7()}`, 'For shop A'),
                messageChange(b.phoneId, `wamid.${uuidv7()}`, 'For shop B'),
              ],
            },
          ],
        },
        { ids: { wa_business_account: [waba], wa_phone_number: [a.phoneId, b.phoneId] } },
      );
      expect(await process(id)).toMatchObject({ status: 'processed', routed: true, stored: 2 });
      expect(await texts(a.tenant)).toEqual(['For shop A']);
      expect(await texts(b.tenant)).toEqual(['For shop B']);
      expect(await eventRow(id)).toMatchObject({
        processed_at: expect.any(Date) as Date,
        error: null,
      });
      expect(await process(id)).toEqual({ status: 'already_processed' });
    });

    it('a number whose WhatsApp account belongs to another workspace still gets its messages', async () => {
      const waba = `waba-${uuidv7()}`;
      const owner = await newWorkspace(waba);
      const other = await newWorkspace();
      const id = await insertEvent(
        {
          object: 'whatsapp_business_account',
          entry: [
            { id: waba, changes: [messageChange(other.phoneId, `wamid.${uuidv7()}`, 'Hello')] },
          ],
        },
        { ids: { wa_business_account: [waba], wa_phone_number: [other.phoneId] } },
      );
      expect(await process(id)).toMatchObject({ status: 'processed', stored: 1 });
      expect(await texts(other.tenant)).toEqual(['Hello']);
      expect(await texts(owner.tenant)).toEqual([]);
    });
  });

  describe('unprocessed webhook events', () => {
    const delivery = async () => {
      const ws = await newWorkspace();
      return {
        ws,
        payload: {
          object: 'whatsapp_business_account',
          entry: [{ id: 'w', changes: [messageChange(ws.phoneId, `wamid.${uuidv7()}`, 'Hi')] }],
        },
      };
    };

    it('queues an event whose job was lost, and it is processed', async () => {
      const { ws, payload } = await delivery();
      const id = await insertEvent(payload, { tenant: ws.tenant, ageSeconds: 600 });
      expect((await service.sweepWebhooks()).queued).toBe(1);
      await vi.waitFor(async () => expect((await eventRow(id))?.processed_at).not.toBeNull(), {
        timeout: 10_000,
      });
      expect(await texts(ws.tenant)).toEqual(['Hi']);
      // Processed now, so there is nothing left to find.
      expect(await service.sweepWebhooks()).toEqual({ found: 0, queued: 0 });
    });

    it('leaves fresh events and very old ones alone', async () => {
      const { ws, payload } = await delivery();
      const fresh = await insertEvent(payload, { tenant: ws.tenant, ageSeconds: 30 });
      const old = await insertEvent(payload, { tenant: ws.tenant, ageSeconds: 2 * 86_400 });
      expect((await service.sweepWebhooks()).queued).toBe(0);
      await q('DELETE FROM webhook_events WHERE id = ANY($1)', [[fresh, old]]);
    });

    it('tries a failed event again only after a while', async () => {
      const { ws, payload } = await delivery();
      const id = await insertEvent(payload, { tenant: ws.tenant, ageSeconds: 600 });
      // A job that failed for good a moment ago: its payload names no event.
      const failed = await metaQueue.add(META_EVENT_JOB, { broken: true }, { jobId: id });
      await vi.waitFor(async () => expect(await failed.getState()).toBe('failed'), {
        timeout: 10_000,
      });
      expect((await service.sweepWebhooks()).queued).toBe(0);
      const later = Date.now() + WEBHOOKS_SWEEP_FAILED_EVERY_MS + 1_000;
      expect((await service.sweepWebhooks(later)).queued).toBe(1);
      await vi.waitFor(async () => expect((await eventRow(id))?.processed_at).not.toBeNull(), {
        timeout: 10_000,
      });
    });
  });

  describe('outbound messages without a job', () => {
    const queuedMessage = async (ageSeconds: number) => {
      const ws = await newWorkspace();
      const contact = uuidv7();
      const conversation = uuidv7();
      const id = uuidv7();
      await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Riya')`, [
        contact,
        ws.tenant,
      ]);
      await q(
        `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status, last_activity_at)
         VALUES ($1, $2, $3, $4, 'open', now())`,
        [conversation, ws.tenant, ws.channel, contact],
      );
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'text', '{"type":"text","text":"Yes"}', 'queued', now(), now(), now() - make_interval(secs => $5))`,
        [id, ws.tenant, conversation, ws.channel, ageSeconds],
      );
      return { id, ...ws };
    };
    const messageRow = async (id: string) =>
      (
        await q<{ status: string; error_code: string | null; error_text: string | null }>(
          'SELECT status, error_code, error_text FROM messages WHERE id = $1',
          [id],
        )
      )[0]!;

    it('fails a lost send with a clear reason, and tells the open inbox', async () => {
      const lost = await queuedMessage(1_200);
      const fresh = await queuedMessage(60);
      expect(await service.sweepOutbound()).toEqual({ found: 1, failed: 1 });
      expect(await messageRow(lost.id)).toMatchObject({
        status: 'failed',
        error_code: 'not_confirmed',
        error_text: expect.stringContaining('could not confirm') as string,
      });
      expect((await messageRow(fresh.id)).status).toBe('queued');
      await vi.waitFor(() =>
        expect(published).toContainEqual(
          expect.objectContaining({
            type: 'message.status',
            messageId: lost.id,
            status: 'failed',
          }),
        ),
      );
    });

    it('leaves a message whose job still waits', async () => {
      const waiting = await queuedMessage(1_200);
      const job = await outboundQueue.add(
        MESSAGE_SEND_JOB,
        {},
        { jobId: waiting.id, delay: 600_000 },
      );
      expect((await service.sweepOutbound()).failed).toBe(0);
      expect((await messageRow(waiting.id)).status).toBe('queued');
      await job.remove();
    });
  });

  it('deletes raw deliveries after 30 days and keeps younger ones', async () => {
    const day = 86_400;
    const old = await insertEvent({ object: 'page' }, { ageSeconds: 31 * day });
    const kept = await insertEvent({ object: 'page' }, { ageSeconds: 29 * day });
    expect(await service.deleteOldWebhooks()).toBe(1);
    expect(await eventRow(old)).toBeUndefined();
    expect(await eventRow(kept)).toBeDefined();
  });
});
