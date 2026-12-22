import { Writable } from 'node:stream';
import { metaSignature } from '@setubandh/channels';
import { adminQuery } from '@setubandh/testing';
import { META_QUEUE } from '@setubandh/shared';
import { Queue } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { describeRouteAccess } from '../src/core/access';
import { LOG_DESTINATION } from '../src/core/logging';
import { BullMetaEventQueue, META_EVENT_QUEUE, type MetaEventQueue } from '../src/modules/webhooks';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-15 webhook ingress on real Postgres and Valkey (requirements §10.4, rule 6).
const APP_SECRET = 'meta-app-secret-for-tests';
const VERIFY_TOKEN = 'verify-token-for-tests';
const PHONE_NUMBER_ID = '106540352242922';
const WABA_ID = '102290129340398';
const CUSTOMER_TEXT = 'Is the blue kurta still in stock?';
const CUSTOMER_PHONE = '919812345678';

/** A WhatsApp text message delivery, as Meta sends it. */
function whatsappDelivery(phoneNumberId = PHONE_NUMBER_ID, wabaId = WABA_ID) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550783881', phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: 'Riya' }, wa_id: CUSTOMER_PHONE }],
              messages: [
                {
                  from: CUSTOMER_PHONE,
                  id: `wamid.${uuidv7()}`,
                  timestamp: '1765800000',
                  type: 'text',
                  text: { body: CUSTOMER_TEXT },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Wraps the real queue so a test can make enqueueing fail. */
class SwitchableQueue implements MetaEventQueue {
  fail = false;
  constructor(private readonly real: BullMetaEventQueue) {}
  enqueue(id: string): Promise<void> {
    return this.fail ? Promise.reject(new Error('Valkey unavailable')) : this.real.enqueue(id);
  }
  onApplicationShutdown(): Promise<void> {
    return this.real.onApplicationShutdown();
  }
}

describe('Meta webhook ingress (requirements §10.4)', () => {
  let t: AuthTestApp;
  let jobs: Queue;
  let queue: SwitchableQueue;
  const logs: string[] = [];
  const capture = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });

  const post = (body: string, signature?: string) =>
    t.app.inject({
      method: 'POST',
      url: '/webhooks/meta',
      payload: body,
      headers: {
        'content-type': 'application/json',
        ...(signature === undefined ? {} : { 'x-hub-signature-256': signature }),
      },
    });
  const signedPost = (payload: object) => {
    const body = JSON.stringify(payload);
    return post(body, metaSignature(body, APP_SECRET));
  };
  const events = () =>
    adminQuery<{
      id: string;
      tenant_id: string | null;
      external_ids: Record<string, string[]>;
      payload: unknown;
      processed_at: Date | null;
    }>(t.db.adminUrl, 'SELECT * FROM webhook_events ORDER BY created_at, id');

  beforeAll(async () => {
    queue = new SwitchableQueue(new BullMetaEventQueue(inject('valkeyUrl')));
    t = await bootAuthApi({
      env: { META_APP_SECRET: APP_SECRET, META_VERIFY_TOKEN: VERIFY_TOKEN },
      override: (b) =>
        b
          .overrideProvider(LOG_DESTINATION)
          .useValue(capture)
          .overrideProvider(META_EVENT_QUEUE)
          .useValue(queue),
    });
    jobs = new Queue(META_QUEUE, { connection: { url: inject('valkeyUrl') } });
  }, 120_000);

  afterAll(async () => {
    await jobs?.close();
    await t?.close();
  });

  beforeEach(async () => {
    queue.fail = false;
    await adminQuery(t.db.adminUrl, 'DELETE FROM webhook_events');
  });

  describe('subscription handshake', () => {
    it('answers the challenge as plain text when the verify token matches', async () => {
      const res = await t.app.inject({
        method: 'GET',
        url: `/webhooks/meta?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1158201444`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.body).toBe('1158201444');
    });

    it('refuses a wrong token, a wrong mode or missing parameters with 403', async () => {
      for (const query of [
        'hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1',
        `hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`,
        `hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}`,
        '',
      ]) {
        const res = await t.app.inject({ method: 'GET', url: `/webhooks/meta?${query}` });
        expect(res.statusCode, query).toBe(403);
      }
    });
  });

  describe('AC: invalid signature returns 401 and stores nothing', () => {
    const body = JSON.stringify(whatsappDelivery());

    it('refuses a missing header, a wrong secret and a valid signature over a changed body', async () => {
      const changed = body.replace(CUSTOMER_TEXT, 'Send me a refund');
      for (const [label, res] of [
        ['missing header', await post(body)],
        ['wrong secret', await post(body, metaSignature(body, 'not-the-app-secret'))],
        ['changed body', await post(changed, metaSignature(body, APP_SECRET))],
        ['malformed header', await post(body, 'sha256=xyz')],
      ] as const) {
        expect(res.statusCode, label).toBe(401);
      }
      expect(await events()).toEqual([]);
    });

    it('accepts a valid signature: 200 with an empty body, one row and one job', async () => {
      const res = await post(body, metaSignature(body, APP_SECRET));
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('');
      const rows = await events();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.payload).toEqual(JSON.parse(body));
      const job = await jobs.getJob(rows[0]!.id);
      expect(job?.name).toBe('meta.event');
      expect(job?.data).toEqual({ webhookEventId: rows[0]!.id });
      expect(job?.opts.attempts).toBe(5);
      expect(job?.opts.backoff).toMatchObject({ type: 'exponential' });
    });

    it('checks the exact bytes: whitespace Meta sent is part of the signature', async () => {
      const spaced = JSON.stringify(whatsappDelivery(), null, 2);
      expect((await post(spaced, metaSignature(spaced, APP_SECRET))).statusCode).toBe(200);
      expect(
        (await post(spaced, metaSignature(JSON.stringify(JSON.parse(spaced)), APP_SECRET)))
          .statusCode,
      ).toBe(401);
    });
  });

  describe('routing', () => {
    it('stores the workspace when a channel route matches the phone number id', async () => {
      const tenantId = await seedTenant();
      const phone = `${Date.now()}`;
      const channelId = uuidv7();
      await adminQuery(
        t.db.adminUrl,
        `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
         VALUES ($1, $2, 'whatsapp', 'Shop', $3, '{"wabaId":"1"}', 'v1.sealed')`,
        [channelId, tenantId, phone],
      );
      await adminQuery(
        t.db.adminUrl,
        `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
         VALUES ($1, 'wa_phone_number', $2, $3, $4)`,
        [uuidv7(), phone, tenantId, channelId],
      );
      expect((await signedPost(whatsappDelivery(phone, 'unknown-waba'))).statusCode).toBe(200);
      const [row] = await events();
      expect(row!.tenant_id).toBe(tenantId);
      expect(row!.external_ids).toEqual({
        wa_business_account: ['unknown-waba'],
        wa_phone_number: [phone],
      });
    });

    it('AC: unknown asset ids are stored with tenant_id null and the ids they carried', async () => {
      expect((await signedPost(whatsappDelivery('999000111', '888000111'))).statusCode).toBe(200);
      const [row] = await events();
      expect(row!.tenant_id).toBeNull();
      expect(row!.external_ids).toEqual({
        wa_business_account: ['888000111'],
        wa_phone_number: ['999000111'],
      });
      // Still queued: the worker marks it "unrouted" (apps/worker/test/meta-event.int.test.ts).
      expect(await jobs.getJob(row!.id)).toBeDefined();
    });

    it('stores a signed delivery that is not shaped like Meta’s, unrouted, instead of losing it', async () => {
      expect((await signedPost({ hello: 'world' })).statusCode).toBe(200);
      const [row] = await events();
      expect(row).toMatchObject({ tenant_id: null, external_ids: {} });
    });
  });

  it('stores the same delivery twice as two rows with two jobs (processing is idempotent)', async () => {
    const body = JSON.stringify(whatsappDelivery());
    const signature = metaSignature(body, APP_SECRET);
    expect((await post(body, signature)).statusCode).toBe(200);
    expect((await post(body, signature)).statusCode).toBe(200);
    const rows = await events();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.id).not.toBe(rows[1]!.id);
  });

  it('accepts a batched delivery of 3 MB, and refuses one that is far too large', async () => {
    const batch = (megabytes: number) => {
      const delivery = whatsappDelivery();
      const messages = delivery.entry[0]!.changes[0]!.value.messages;
      messages[0]!.text.body = 'x'.repeat(megabytes * 1_000_000);
      return delivery;
    };
    const before = (await events()).length;
    expect((await signedPost(batch(3))).statusCode).toBe(200);
    expect((await events()).length).toBe(before + 1);
    expect((await signedPost(batch(5))).statusCode).toBe(413);
  });

  it('answers 500 when the event cannot be queued, so Meta retries', async () => {
    queue.fail = true;
    const res = await signedPost(whatsappDelivery());
    expect(res.statusCode).toBe(500);
  });

  it('logs the event id, object and routing result, never the payload, numbers or token', async () => {
    logs.length = 0;
    await signedPost(whatsappDelivery());
    await t.app.inject({
      method: 'GET',
      url: `/webhooks/meta?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=42`,
    });
    const [row] = await events();
    const all = logs.join('\n');
    expect(all).toContain(row!.id);
    expect(all).toContain('whatsapp_business_account');
    expect(all).toContain('"routing":"unrouted"');
    expect(all).not.toContain(CUSTOMER_TEXT);
    expect(all).not.toContain(CUSTOMER_PHONE);
    expect(all).not.toContain('Riya');
    expect(all).not.toContain(VERIFY_TOKEN);
    expect(all).not.toContain(APP_SECRET);
  });

  it('declares both webhook routes @Public, outside /v1', () => {
    const routes = describeRouteAccess(t.app).filter((r) => r.path === '/webhooks/meta');
    expect(routes.map((r) => `${r.method} ${r.access}`).sort()).toEqual([
      'GET public',
      'POST public',
    ]);
  });

  async function seedTenant(): Promise<string> {
    const id = uuidv7();
    await adminQuery(
      t.db.adminUrl,
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Kesari Threads', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [id, `kesari-${id}`],
    );
    return id;
  }
});
