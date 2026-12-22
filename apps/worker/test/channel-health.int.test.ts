import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createSecretBox, sealPageCredentials, sealWhatsappCredentials } from '@setubandh/channels';
import { migrate } from '@setubandh/db';
import { CHANNEL_CHECK_JOB, MESSAGE_SEND_JOB, META_EVENT_JOB } from '@setubandh/shared';
import {
  adminQuery,
  createTestDatabase,
  graphError,
  startFakeGraph,
  testEnv,
  type FakeGraph,
  type TestDatabase,
} from '@setubandh/testing';
import type { Job, Queue } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { WorkerMetrics } from '../src/core/metrics';
import { MessageSendProcessor } from '../src/modules/outbound';
import { ChannelHealthService } from '../src/modules/platform';
import { MetaEventProcessor } from '../src/modules/webhooks';

// M1-26: a broken token flags the channel once and tells Owners and Admins; the daily check asks
// Meta about every channel's token; webhooks record when Meta last delivered. Real Postgres and
// Valkey; a fake Graph API plays Meta.
describe('Channel health (M1-26)', () => {
  let app: INestApplicationContext;
  let health: ChannelHealthService;
  let graph: FakeGraph;
  let testDb: TestDatabase;
  let env: Record<string, string>;
  const tenant = uuidv7();
  const whatsapp = uuidv7();
  const messenger = uuidv7();
  const PHONE = '109876543210001';
  const WABA = '209876543210001';
  const PAGE = '106540352242999';
  const WA_TOKEN = 'EAAG-wa-token';
  const PAGE_TOKEN = 'EAAG-page-token';
  const people = {
    owner: { membership: uuidv7(), user: uuidv7(), role: 'owner' },
    admin: { membership: uuidv7(), user: uuidv7(), role: 'admin' },
    agent: { membership: uuidv7(), user: uuidv7(), role: 'agent' },
  };

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);
  const channelRow = async (id: string) =>
    (
      await q<{
        status: string;
        status_reason: string | null;
        token_checked_at: Date | null;
        token_expires_at: Date | null;
        last_webhook_at: Date | null;
        external_meta: Record<string, unknown>;
      }>(
        `SELECT status, status_reason, token_checked_at, token_expires_at, last_webhook_at,
                external_meta FROM channels WHERE id = $1`,
        [id],
      )
    )[0]!;
  const notificationsFor = (channelId: string) =>
    q<{ membership_id: string; type: string; data: Record<string, unknown> }>(
      `SELECT membership_id, type, data FROM notifications WHERE data->>'channelId' = $1`,
      [channelId],
    );
  const auditsFor = (channelId: string) =>
    q<{ action: string; actor_type: string; actor_id: string | null; metadata: object }>(
      `SELECT action, actor_type, actor_id, metadata FROM audit_logs WHERE target_id = $1`,
      [channelId],
    );
  const reset = async (id: string) => {
    await q(`UPDATE channels SET status = 'connected', status_reason = NULL WHERE id = $1`, [id]);
    await q(`DELETE FROM notifications WHERE data->>'channelId' = $1`, [id]);
  };
  const emailAdds = () => {
    const queue = (health as unknown as { emailQueue: Queue }).emailQueue;
    return vi.spyOn(queue, 'add').mockResolvedValue({} as never);
  };
  const debugTokenReply = (data: Record<string, unknown>) =>
    graph.on('GET', 'debug_token', { body: { data } });

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    graph = await startFakeGraph();
    env = {
      ...testEnv(),
      NODE_ENV: 'test',
      REDIS_URL: `${inject('valkeyUrl')}/10`,
      DATABASE_URL: testDb.appUrl,
      META_GRAPH_BASE_URL: graph.url,
      META_APP_ID: '424242',
      META_APP_SECRET: 'app-secret',
      APP_URL: 'https://app.test',
    };
    const box = createSecretBox(env.ENCRYPTION_KEY!);
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Riya Boutique', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `boutique-${tenant}`],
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
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'Boutique WhatsApp', $3, $4, $5),
              ($6, $2, 'messenger', 'Boutique Page', $7, $8, $9)`,
      [
        whatsapp,
        tenant,
        PHONE,
        JSON.stringify({
          wabaId: WABA,
          displayNumber: '+91 98765 43210',
          verifiedName: 'Riya Boutique',
          quality: 'GREEN',
          tier: 'TIER_1K',
        }),
        sealWhatsappCredentials(box, { accessToken: WA_TOKEN, pin: '123456' }),
        messenger,
        PAGE,
        JSON.stringify({ pageId: PAGE }),
        sealPageCredentials(box, { pageAccessToken: PAGE_TOKEN }),
      ],
    );
    await q(
      `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
       VALUES ($1, 'wa_phone_number', $2, $3, $4), ($5, 'fb_page', $6, $3, $7)`,
      [uuidv7(), PHONE, tenant, whatsapp, uuidv7(), PAGE, messenger],
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    health = app.get(ChannelHealthService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await graph?.close();
    await testDb?.drop();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    graph.reset();
    await reset(whatsapp);
    await reset(messenger);
  });

  describe('AC: a send refused for the token flags the channel once and tells Owners and Admins', () => {
    const queued = async () => {
      const contact = uuidv7();
      const conversation = uuidv7();
      const customer = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
      await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Arjun')`, [
        contact,
        tenant,
      ]);
      await q(
        `INSERT INTO contact_identities (id, tenant_id, contact_id, channel_id, channel_type, external_id)
         VALUES ($1, $2, $3, $4, 'messenger', $5)`,
        [uuidv7(), tenant, contact, messenger, customer],
      );
      await q(
        `INSERT INTO conversations (id, tenant_id, contact_id, channel_id, status)
         VALUES ($1, $2, $3, $4, 'open')`,
        [conversation, tenant, contact, messenger],
      );
      const id = uuidv7();
      const createdAt = new Date();
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, status, sent_at, created_at)
         VALUES ($1, $2, $3, $4, 'out', 'agent', 'text', $5, 'queued', now(), $6)`,
        [
          id,
          tenant,
          conversation,
          messenger,
          JSON.stringify({ type: 'text', text: 'Yes' }),
          createdAt,
        ],
      );
      return app.get(MessageSendProcessor).process({
        id,
        name: MESSAGE_SEND_JOB,
        data: { tenantId: tenant, messageId: id, messageCreatedAt: createdAt.toISOString() },
        attemptsMade: 0,
        opts: { attempts: 5 },
      } as unknown as Job);
    };

    it('flags needs_attention with the reason, notifies, emails and audits; a second failure does not repeat it', async () => {
      const adds = emailAdds();
      graph.on('POST', `${PAGE}/messages`, {
        status: 401,
        body: graphError(190, 'Error validating access token'),
      });
      expect(await queued()).toMatchObject({ status: 'failed', code: '190' });

      expect(await channelRow(messenger)).toMatchObject({
        status: 'needs_attention',
        status_reason: 'token_invalid',
      });
      const rows = await notificationsFor(messenger);
      expect(rows.map((r) => r.membership_id).sort()).toEqual(
        [people.owner.membership, people.admin.membership].sort(),
      );
      expect(rows[0]).toMatchObject({
        type: 'channel_needs_attention',
        data: {
          channelId: messenger,
          channelName: 'Boutique Page',
          channelType: 'messenger',
          reason: 'token_invalid',
        },
      });
      expect(adds).toHaveBeenCalledTimes(2);
      const job = adds.mock.calls[0]![1] as Record<string, string>;
      expect(job.template).toBe('channel_needs_attention');
      expect(job.subject).toBe('Boutique Page needs attention in Riya Boutique');
      expect(job.html).toContain('https://app.test/settings/channels');
      expect(job.text).not.toContain(PAGE_TOKEN);
      const recipients = adds.mock.calls.map((c) => (c[1] as { to: string }).to).sort();
      expect(recipients.every((to) => /^(owner|admin)-/.test(to))).toBe(true);
      expect(await auditsFor(messenger)).toContainEqual(
        expect.objectContaining({
          action: 'channel.needs_attention',
          actor_type: 'system',
          actor_id: null,
          metadata: { reason: 'token_invalid', channelType: 'messenger' },
        }),
      );

      // The next failure finds the channel already flagged: nobody is told twice.
      expect(await queued()).toMatchObject({ status: 'failed', code: '190' });
      expect(await notificationsFor(messenger)).toHaveLength(2);
      expect(adds).toHaveBeenCalledTimes(2);
    });

    it('records a removed permission as permission_missing', async () => {
      emailAdds();
      graph.on('POST', `${PAGE}/messages`, {
        status: 403,
        body: graphError(200, 'Permission denied'),
      });
      await queued();
      expect(await channelRow(messenger)).toMatchObject({
        status: 'needs_attention',
        status_reason: 'permission_missing',
      });
    });

    it('leaves the channel alone when a send fails for the message itself', async () => {
      const adds = emailAdds();
      graph.on('POST', `${PAGE}/messages`, { status: 400, body: graphError(551, 'unavailable') });
      const errors = app.get(WorkerMetrics).metaSendErrors;
      const before = (await errors.get()).values.find((v) => v.labels.code === '551')?.value ?? 0;
      expect(await queued()).toMatchObject({ status: 'failed', code: '551' });
      // M1-34: the Meta error is counted by channel type and code.
      const after = (await errors.get()).values.find(
        (v) => v.labels.code === '551' && v.labels.channel_type === 'messenger',
      );
      expect(after?.value).toBe(before + 1);
      expect((await channelRow(messenger)).status).toBe('connected');
      expect(adds).not.toHaveBeenCalled();
    });
  });

  describe('AC: the daily check asks Meta about every channel', () => {
    it('queues one check per routed channel, once a day', async () => {
      const queue = (health as unknown as { queue: Queue }).queue;
      const adds = vi.spyOn(queue, 'add').mockResolvedValue({} as never);
      expect(await health.fanOut(new Date('2026-12-20T03:17:00Z'))).toBe(2);
      const ids = adds.mock.calls.map((c) => [c[0], c[2]?.jobId]);
      expect(ids).toEqual(
        expect.arrayContaining([
          [CHANNEL_CHECK_JOB, `check-${whatsapp}-2026-12-20`],
          [CHANNEL_CHECK_JOB, `check-${messenger}-2026-12-20`],
        ]),
      );
    });

    it('stores the expiry and the number quality and tier when the token is fine', async () => {
      const expires = Math.floor(Date.parse('2027-02-18T00:00:00Z') / 1000);
      debugTokenReply({
        is_valid: true,
        expires_at: expires,
        scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'],
      });
      graph.on('GET', PHONE, {
        body: {
          display_phone_number: '+91 98765 43210',
          verified_name: 'Riya Boutique',
          quality_rating: 'YELLOW',
          messaging_limit_tier: 'TIER_10K',
        },
      });
      expect(await health.check(tenant, whatsapp)).toEqual({
        status: 'ok',
        expiresAt: '2027-02-18T00:00:00.000Z',
      });
      const row = await channelRow(whatsapp);
      expect(row).toMatchObject({ status: 'connected', status_reason: null });
      expect(row.token_checked_at).not.toBeNull();
      expect(row.token_expires_at?.toISOString()).toBe('2027-02-18T00:00:00.000Z');
      expect(row.external_meta).toMatchObject({
        quality: 'YELLOW',
        tier: 'TIER_10K',
        wabaId: WABA,
      });

      // debug_token used the app token, never logged; the number used the channel token.
      const debug = graph.calls.find((c) => c.path === 'debug_token')!;
      expect(debug.query).toMatchObject({
        input_token: WA_TOKEN,
        access_token: '424242|app-secret',
      });
      expect(graph.calls.find((c) => c.path === PHONE)!.headers.authorization).toBe(
        `Bearer ${WA_TOKEN}`,
      );
    });

    it('flags WhatsApp and Messenger when Meta says the token is no longer valid', async () => {
      const adds = emailAdds();
      debugTokenReply({ is_valid: false, expires_at: 0, scopes: [] });
      expect(await health.check(tenant, whatsapp)).toEqual({
        status: 'flagged',
        reason: 'token_invalid',
        notified: true,
      });
      expect(await health.check(tenant, messenger)).toEqual({
        status: 'flagged',
        reason: 'token_invalid',
        notified: true,
      });
      expect((await channelRow(whatsapp)).status).toBe('needs_attention');
      expect((await channelRow(messenger)).status).toBe('needs_attention');
      expect(adds).toHaveBeenCalledTimes(4);
    });

    it('flags a token that lost the channel permission', async () => {
      emailAdds();
      debugTokenReply({ is_valid: true, scopes: ['pages_show_list'] });
      expect(await health.check(tenant, messenger)).toMatchObject({
        status: 'flagged',
        reason: 'permission_missing',
      });
    });

    it('flags a restricted WhatsApp account found by the number lookup', async () => {
      emailAdds();
      debugTokenReply({ is_valid: true, scopes: [] });
      graph.on('GET', PHONE, { status: 400, body: graphError(131031, 'Account locked') });
      expect(await health.check(tenant, whatsapp)).toMatchObject({
        status: 'flagged',
        reason: 'account_restricted',
      });
    });

    it('throws when Meta cannot be reached, so the job retries, and changes nothing', async () => {
      graph.on('GET', 'debug_token', { status: 500, body: graphError(2, 'Service unavailable') });
      await expect(health.check(tenant, messenger)).rejects.toThrow();
      expect((await channelRow(messenger)).status).toBe('connected');
    });

    it('skips a disconnected channel', async () => {
      await q(`UPDATE channels SET status = 'disconnected' WHERE id = $1`, [messenger]);
      expect(await health.check(tenant, messenger)).toEqual({
        status: 'skipped',
        reason: 'disconnected',
      });
      expect(graph.calls).toHaveLength(0);
    });
  });

  it('AC: a webhook records when Meta last delivered for the channel, at most once a minute', async () => {
    await q(`UPDATE channels SET last_webhook_at = NULL WHERE id = $1`, [messenger]);
    graph.on('GET', /^\d+$/, { body: { first_name: 'Arjun', last_name: 'M' } });
    const deliver = async () => {
      const id = uuidv7();
      await q(
        `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload)
         VALUES ($1, 'meta', $2, '{}', $3)`,
        [
          id,
          tenant,
          JSON.stringify({
            object: 'page',
            entry: [
              {
                id: PAGE,
                time: Date.now(),
                messaging: [
                  {
                    sender: { id: '6781234599990001' },
                    recipient: { id: PAGE },
                    timestamp: Date.now(),
                    message: { mid: `m_${uuidv7()}`, text: 'Hello' },
                  },
                ],
              },
            ],
          }),
        ],
      );
      await app.get(MetaEventProcessor).process({
        id,
        name: META_EVENT_JOB,
        data: { webhookEventId: id },
        attemptsMade: 0,
        opts: { attempts: 5 },
      } as unknown as Job);
    };
    await deliver();
    const first = (await channelRow(messenger)).last_webhook_at;
    expect(first).not.toBeNull();
    await deliver();
    expect((await channelRow(messenger)).last_webhook_at?.getTime()).toBe(first!.getTime());
  });
});
