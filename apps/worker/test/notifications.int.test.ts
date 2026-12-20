import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createSecretBox, sealWhatsappCredentials } from '@setubandh/channels';
import { migrate } from '@setubandh/db';
import {
  inboundMessagePayload,
  startMetaSandbox,
  type MetaSandbox,
  type SandboxPhone,
} from '@setubandh/meta-sandbox';
import {
  META_EVENT_JOB,
  NOTIFICATIONS_PUSH_JOB,
  NOTIFICATIONS_QUEUE,
  pushPayloadFor,
  type NotificationsPushJob,
} from '@setubandh/shared';
import {
  adminQuery,
  createTestDatabase,
  generateVapidKeys,
  startFakePushService,
  testEnv,
  type FakeBrowserSubscription,
  type FakePushService,
  type TestDatabase,
} from '@setubandh/testing';
import { Queue, type Job } from 'bullmq';
import { decrypt } from 'http_ece';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { ChannelHealthService, PUSH_TTL_SECONDS } from '../src/modules/platform';
import { MetaEventProcessor } from '../src/modules/webhooks';

// M1-29: browser pushes (VAPID + aes128gcm, checked byte for byte against a fake push service),
// notifications for customer messages, and channel problems following each member's switches.
// Real Postgres and Valkey; the fake Meta (@setubandh/meta-sandbox) plays the customer.
describe('notifications in the worker (M1-29)', () => {
  let app: INestApplicationContext;
  let testDb: TestDatabase;
  let pushService: FakePushService;
  let sandbox: MetaSandbox;
  let phone: SandboxPhone;
  let queue: Queue;
  let env: Record<string, string>;
  const vapid = generateVapidKeys();
  const tenant = uuidv7();
  const channel = uuidv7();
  const token = 'EAAG-sandbox-token';
  const people = {
    owner: { membership: uuidv7(), user: uuidv7(), role: 'owner' },
    admin: { membership: uuidv7(), user: uuidv7(), role: 'admin' },
    agent: { membership: uuidv7(), user: uuidv7(), role: 'agent' },
  };
  let seq = 0;
  let clock = Date.parse('2026-12-20T10:00:00Z');

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);
  const waitFor = async <T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (done(value) || Date.now() > end) return value;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const subscribe = async (user: string, status = 201) => {
    const s = pushService.subscribe(status);
    await q(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4, $5)`,
      [uuidv7(), user, s.endpoint, s.p256dh, s.auth],
    );
    return s;
  };
  const deliveriesTo = (s: FakeBrowserSubscription) =>
    pushService.deliveries.filter((d) => s.endpoint.endsWith(d.path));
  const open = (s: FakeBrowserSubscription, body: Buffer) =>
    JSON.parse(
      decrypt(body, {
        version: 'aes128gcm',
        privateKey: s.ecdh,
        authSecret: s.authSecret,
      }).toString('utf8'),
    ) as unknown;
  const rows = (membership: string, type: string) =>
    q<{ id: string; data: Record<string, unknown>; read_at: Date | null }>(
      `SELECT id, data, read_at FROM notifications WHERE membership_id = $1 AND type = $2`,
      [membership, type],
    );
  const customerWrites = async (body: string, customer = { waId: '', name: '' }) => {
    const id = uuidv7();
    clock += 60_000;
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload) VALUES ($1, 'meta', $2, '{}', $3)`,
      [
        id,
        tenant,
        JSON.stringify(
          inboundMessagePayload({
            phone,
            customer,
            id: `wamid.${uuidv7()}`,
            at: clock,
            message: { type: 'text', text: { body } },
          }),
        ),
      ],
    );
    await app.get(MetaEventProcessor).process({
      id,
      name: META_EVENT_JOB,
      data: { webhookEventId: id },
      attemptsMade: 0,
      opts: { attempts: 5 },
    } as unknown as Job);
    return id;
  };
  const newCustomer = () => {
    seq += 1;
    return { waId: `9197${String(seq).padStart(8, '0')}`, name: `Customer ${seq}` };
  };
  const conversationOf = async (waId: string) =>
    (
      await q<{ id: string }>(
        `SELECT c.id FROM conversations c JOIN contact_identities i ON i.contact_id = c.contact_id
         WHERE i.external_id = $1`,
        [waId],
      )
    )[0]!.id;

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    pushService = await startFakePushService();
    sandbox = await startMetaSandbox({
      port: 0,
      appSecret: 'sandbox-secret',
      appId: '1234',
      hooksUrl: 'http://127.0.0.1:9',
      stateDir: null,
    });
    phone = sandbox.state.addPhone({ displayNumber: '+91 90000 00002', verifiedName: 'Shop' });
    sandbox.state.data.tokens[token] = { wabaId: phone.wabaId };
    const s3 = inject('s3');
    env = {
      ...testEnv(),
      NODE_ENV: 'test',
      // Own Valkey database: other worker tests run on the same container in parallel.
      REDIS_URL: `${inject('valkeyUrl')}/12`,
      DATABASE_URL: testDb.appUrl,
      META_GRAPH_BASE_URL: sandbox.url,
      APP_URL: 'https://app.test',
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      S3_ENDPOINT: s3.endpoint,
      S3_BUCKET: s3.bucket,
      S3_ACCESS_KEY: s3.accessKey,
      S3_SECRET_KEY: s3.secretKey,
    };
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `shop-${tenant}`],
    );
    for (const [name, p] of Object.entries(people)) {
      await q(`INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, 'x')`, [
        p.user,
        `${name}-${p.user}@test.dev`,
        name,
      ]);
      await q(`INSERT INTO memberships (id, user_id, tenant_id, role) VALUES ($1, $2, $3, $4)`, [
        p.membership,
        p.user,
        tenant,
        p.role,
      ]);
    }
    const sealed = sealWhatsappCredentials(createSecretBox(env.ENCRYPTION_KEY!), {
      accessToken: token,
      pin: '123456',
    });
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'Shop WhatsApp', $3, $4, $5)`,
      [channel, tenant, phone.phoneNumberId, JSON.stringify({ wabaId: phone.wabaId }), sealed],
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    queue = new Queue(NOTIFICATIONS_QUEUE, { connection: { url: env.REDIS_URL } });
  }, 120_000);

  afterAll(async () => {
    await queue?.close();
    await app?.close();
    await sandbox?.close();
    await pushService?.close();
    await testDb?.drop();
  });

  describe('browser push', () => {
    const job = (membershipId: string): NotificationsPushJob => ({
      tenantId: tenant,
      membershipId,
      notificationType: 'assigned',
      payload: pushPayloadFor(tenant, 'assigned', {
        conversationId: uuidv7(),
        actorName: 'Owner',
        contactName: 'Priya',
        channelType: 'whatsapp',
      }),
    });

    it('AC: a queued push reaches every device of the member within 3 seconds, encrypted for it', async () => {
      const laptop = await subscribe(people.agent.user);
      const phoneDevice = await subscribe(people.agent.user);
      const data = job(people.agent.membership);
      const queuedAt = Date.now();
      await queue.add(NOTIFICATIONS_PUSH_JOB, data);
      await waitFor(
        () => Promise.resolve(deliveriesTo(laptop).length + deliveriesTo(phoneDevice).length),
        (n) => n === 2,
      );
      for (const device of [laptop, phoneDevice]) {
        const [delivery] = deliveriesTo(device);
        expect(delivery, 'delivered').toBeDefined();
        expect(delivery!.receivedAt - queuedAt).toBeLessThan(3_000);
        expect(delivery!.headers).toMatchObject({
          'content-encoding': 'aes128gcm',
          ttl: String(PUSH_TTL_SECONDS),
          urgency: 'high',
          topic: expect.stringMatching(/^[A-Za-z0-9_-]{1,32}$/),
        });
        // VAPID (RFC 8292): a signed JWT and this server's public key.
        expect(delivery!.headers.authorization).toMatch(
          new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${vapid.publicKey}$`),
        );
        const claims = JSON.parse(
          Buffer.from(
            String(delivery!.headers.authorization).split(' ')[1]!.slice(2, -1).split('.')[1]!,
            'base64url',
          ).toString('utf8'),
        ) as { aud: string; sub: string };
        expect(claims).toMatchObject({ aud: pushService.url, sub: 'https://app.test' });
        // Only the browser holding the subscription's private key can read it.
        expect(open(device, delivery!.body)).toEqual(data.payload);
        expect(delivery!.body.toString('latin1')).not.toContain('Priya');
      }
      await waitFor(
        () =>
          q<{ n: number }>(
            `SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1 AND last_used_at IS NOT NULL`,
            [people.agent.user],
          ),
        (r) => r[0]!.n === 2,
      );
    });

    it('deletes a subscription the push service says is gone (410 and 404)', async () => {
      const gone = await subscribe(people.admin.user, 410);
      const unknown = await subscribe(people.admin.user, 404);
      await queue.add(NOTIFICATIONS_PUSH_JOB, job(people.admin.membership));
      const left = await waitFor(
        () =>
          q<{ endpoint: string }>(`SELECT endpoint FROM push_subscriptions WHERE user_id = $1`, [
            people.admin.user,
          ]),
        (r) => r.length === 0,
      );
      expect(left).toEqual([]);
      expect(deliveriesTo(gone)).toHaveLength(1);
      expect(deliveriesTo(unknown)).toHaveLength(1);
    });
  });

  describe('customer messages', () => {
    it('a new conversation notifies Owners and Admins in the app, and Agents only once they opt in', async () => {
      const first = newCustomer();
      await customerWrites('Hello, is the store open?', first);
      const conversationId = await conversationOf(first.waId);
      const forOwner = await waitFor(
        () => rows(people.owner.membership, 'new_conversation'),
        (r) => r.some((n) => n.data.conversationId === conversationId),
      );
      expect(forOwner.find((n) => n.data.conversationId === conversationId)?.data).toEqual({
        conversationId,
        contactName: first.name,
        channelType: 'whatsapp',
      });
      await waitFor(
        () => rows(people.admin.membership, 'new_conversation'),
        (r) => r.some((n) => n.data.conversationId === conversationId),
      );
      expect(await rows(people.agent.membership, 'new_conversation')).toEqual([]);

      // The second message in the same open conversation is not "new".
      await customerWrites('Hello?', first);
      await new Promise((r) => setTimeout(r, 500));
      expect(
        (await rows(people.owner.membership, 'new_conversation')).filter(
          (n) => n.data.conversationId === conversationId,
        ),
      ).toHaveLength(1);

      await q(
        `UPDATE memberships SET notification_preferences = '{"new_conversation":{"inApp":true}}' WHERE id = $1`,
        [people.agent.membership],
      );
      const second = newCustomer();
      await customerWrites('Do you ship to Pune?', second);
      const secondId = await conversationOf(second.waId);
      await waitFor(
        () => rows(people.agent.membership, 'new_conversation'),
        (r) => r.some((n) => n.data.conversationId === secondId),
      );
    });

    it('a message in an assigned conversation notifies the assignee once per unread conversation, with a push', async () => {
      const customer = newCustomer();
      await customerWrites('First message', customer);
      const conversationId = await conversationOf(customer.waId);
      await q(`UPDATE conversations SET assignee_membership_id = $1 WHERE id = $2`, [
        people.agent.membership,
        conversationId,
      ]);
      await q(`DELETE FROM push_subscriptions WHERE user_id = $1`, [people.agent.user]);
      const device = await subscribe(people.agent.user);
      await customerWrites('Can I pay on delivery?', customer);
      const first = await waitFor(
        () => rows(people.agent.membership, 'assigned_message'),
        (r) => r.some((n) => n.data.conversationId === conversationId),
      );
      const row = first.find((n) => n.data.conversationId === conversationId)!;
      await waitFor(
        () => Promise.resolve(deliveriesTo(device).length),
        (n) => n === 1,
      );
      expect(open(device, deliveriesTo(device)[0]!.body)).toMatchObject({
        title: `New message from ${customer.name}`,
        url: `/inbox/${conversationId}?workspace=${tenant}`,
      });

      await customerWrites('Hello?', customer);
      await waitFor(
        () => Promise.resolve(deliveriesTo(device).length),
        (n) => n === 2,
      );
      const after = (await rows(people.agent.membership, 'assigned_message')).filter(
        (n) => n.data.conversationId === conversationId,
      );
      expect(after.map((n) => n.id)).toEqual([row.id]);
      // Only the assignee hears about it.
      expect(
        (await rows(people.owner.membership, 'assigned_message')).filter(
          (n) => n.data.conversationId === conversationId,
        ),
      ).toEqual([]);
    });

    it('AC: turning off push for assigned messages stops the push and keeps the in-app row', async () => {
      const customer = newCustomer();
      await customerWrites('Hi', customer);
      const conversationId = await conversationOf(customer.waId);
      await q(`UPDATE conversations SET assignee_membership_id = $1 WHERE id = $2`, [
        people.agent.membership,
        conversationId,
      ]);
      await q(
        `UPDATE memberships SET notification_preferences = '{"assigned_message":{"push":false}}' WHERE id = $1`,
        [people.agent.membership],
      );
      await q(`DELETE FROM push_subscriptions WHERE user_id = $1`, [people.agent.user]);
      const device = await subscribe(people.agent.user);
      await customerWrites('Still there?', customer);
      await waitFor(
        () => rows(people.agent.membership, 'assigned_message'),
        (r) => r.some((n) => n.data.conversationId === conversationId),
      );
      await new Promise((r) => setTimeout(r, 700));
      expect(deliveriesTo(device)).toEqual([]);
      await q(`UPDATE memberships SET notification_preferences = '{}' WHERE id = $1`, [
        people.agent.membership,
      ]);
    });
  });

  describe('channel problems', () => {
    it('AC: email follows its own switch; in-app and push stay on', async () => {
      const health = app.get(ChannelHealthService);
      const emailQueue = (health as unknown as { emailQueue: Queue }).emailQueue;
      const emails = vi.spyOn(emailQueue, 'add').mockResolvedValue({} as never);
      await q(
        `UPDATE memberships SET notification_preferences = '{"channel_needs_attention":{"email":false}}' WHERE id = $1`,
        [people.owner.membership],
      );
      await q(`DELETE FROM push_subscriptions`);
      const ownerDevice = await subscribe(people.owner.user);
      expect(await health.flag(tenant, channel, 'token_invalid')).toBe(true);
      const sentTo = emails.mock.calls.map((c) => (c[1] as { to: string }).to);
      expect(sentTo).toEqual([`admin-${people.admin.user}@test.dev`]);
      expect(await rows(people.owner.membership, 'channel_needs_attention')).toHaveLength(1);
      expect(await rows(people.admin.membership, 'channel_needs_attention')).toHaveLength(1);
      expect(await rows(people.agent.membership, 'channel_needs_attention')).toEqual([]);
      await waitFor(
        () => Promise.resolve(deliveriesTo(ownerDevice).length),
        (n) => n === 1,
      );
      expect(open(ownerDevice, deliveriesTo(ownerDevice)[0]!.body)).toMatchObject({
        title: 'A channel needs attention',
        url: `/settings/channels?workspace=${tenant}`,
      });
      emails.mockRestore();
    });
  });
});
