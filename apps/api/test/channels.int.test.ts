import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { adminQuery, graphError, startFakeGraph, type FakeGraph } from '@setubandh/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSecretBox } from '../src/core/crypto';
import { LOG_DESTINATION } from '../src/core/logging';
import { adminLogin, createTestAdmin } from './support/admin';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedConversation } from './support/inbox';

// M1-16 connect WhatsApp, on real Postgres (RLS) against a fake Graph API server.
const PASSWORD = 'correct horse battery staple';
const APP_ID = '1234567890';
const APP_SECRET = 'fake-app-secret-value';
const CONFIG_ID = '987654321';
const ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
const BUSINESS_TOKEN = 'EAAG-business-token-should-never-leak';

interface Actor {
  email: string;
  token: string;
  workspaceId: string;
}

let numberSeq = 106540352240000;
const nextIds = () => ({ phoneNumberId: String(++numberSeq), wabaId: String(++numberSeq) });

describe('connect WhatsApp through Embedded Signup (requirements §10.2, FR-CH-01)', () => {
  let t: AuthTestApp;
  let graph: FakeGraph;
  const logs: string[] = [];
  const capture = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });

  const ip = () => `10.90.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    actor: Actor | null,
    payload?: object,
    ws?: string,
    extra: Record<string, string> = {},
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        ...extra,
        'x-forwarded-for': ip(),
        ...(actor
          ? { authorization: `Bearer ${actor.token}`, 'x-workspace-id': ws ?? actor.workspaceId }
          : {}),
      },
    });
  const connect = (actor: Actor, ids = nextIds(), code = 'popup-code') =>
    call('POST', '/v1/channels/whatsapp/embedded-signup', actor, { code, ...ids });

  async function login(email: string): Promise<string> {
    const res = await call('POST', '/v1/auth/login', null, { email, password: PASSWORD });
    return res.json<{ accessToken: string }>().accessToken;
  }

  /** An Owner with a workspace; verified unless asked otherwise. */
  async function owner(name: string, verified = true): Promise<Actor> {
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      name,
      email,
      password: PASSWORD,
      workspaceName: name,
      acceptedTerms: true,
    });
    if (verified) {
      await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) });
    }
    const token = await login(email);
    const list = await t.app.inject({
      method: 'GET',
      url: '/v1/workspaces',
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      email,
      token,
      workspaceId: list.json<{ workspaces: { id: string }[] }>().workspaces[0]!.id,
    };
  }

  /** A verified member with `role` in `of`'s workspace. */
  async function member(of: Actor, role: 'admin' | 'agent'): Promise<Actor> {
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', of, { email, role });
    await call('POST', '/v1/auth/accept-invite', null, {
      token: t.outbox.tokenFor(email),
      name: 'Member',
      password: PASSWORD,
    });
    return { email, token: await login(email), workspaceId: of.workspaceId };
  }

  /** The happy-path Graph API: every step answers like Meta does. */
  function metaWorks(templatePages = 1) {
    graph.on('GET', 'oauth/access_token', {
      body: { access_token: BUSINESS_TOKEN, token_type: 'bearer' },
    });
    graph.on('POST', /^\d+\/register$/, { body: { success: true } });
    graph.on('POST', /^\d+\/subscribed_apps$/, { body: { success: true } });
    graph.on('GET', /^\d+$/, (c) => ({
      body: {
        id: c.path,
        display_phone_number: '+91 98123 45678',
        verified_name: 'Kesari Threads',
        quality_rating: 'GREEN',
        messaging_limit_tier: 'TIER_1K',
      },
    }));
    graph.on('GET', /^\d+\/message_templates$/, (c) => {
      const page = Number(c.query.after ?? '0');
      const last = page >= templatePages - 1;
      return {
        body: {
          data: [
            {
              id: `tpl-${page}`,
              name: `order_update_${page}`,
              language: 'en',
              category: 'UTILITY',
              status: 'APPROVED',
              components: [{ type: 'BODY', text: 'Hi {{1}}, your order is on its way.' }],
              quality_score: { score: 'GREEN' },
            },
          ],
          paging: last
            ? { cursors: { after: 'end' } }
            : { cursors: { after: String(page + 1) }, next: 'https://graph.facebook.com/next' },
        },
      };
    });
  }

  const rows = async (workspaceId: string) => ({
    channels: await adminQuery<{ id: string; credentials_enc: string; external_meta: object }>(
      t.db.adminUrl,
      'SELECT * FROM channels WHERE tenant_id = $1',
      [workspaceId],
    ),
    routes: await adminQuery<{ external_type: string; external_id: string }>(
      t.db.adminUrl,
      'SELECT * FROM channel_routes WHERE tenant_id = $1 ORDER BY external_type',
      [workspaceId],
    ),
    templates: await adminQuery<{ name: string }>(
      t.db.adminUrl,
      'SELECT * FROM wa_templates WHERE tenant_id = $1 ORDER BY name',
      [workspaceId],
    ),
  });

  beforeAll(async () => {
    graph = await startFakeGraph();
    t = await bootAuthApi({
      env: {
        META_APP_ID: APP_ID,
        META_APP_SECRET: APP_SECRET,
        META_ES_CONFIG_ID: CONFIG_ID,
        META_GRAPH_BASE_URL: graph.url,
        ENCRYPTION_KEY,
      },
      override: (b) => b.overrideProvider(LOG_DESTINATION).useValue(capture),
    });
  }, 120_000);

  afterAll(async () => {
    await t?.close();
    await graph?.close();
  });

  beforeEach(() => graph.reset());

  it('gives Owners and Admins the public Embedded Signup config', async () => {
    const o = await owner('Config Shop');
    const res = await call('GET', '/v1/channels/whatsapp/config', o);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      appId: APP_ID,
      configId: CONFIG_ID,
      graphVersion: 'v24.0',
      sdkUrl: 'https://connect.facebook.net/en_US/sdk.js',
    });
    expect(res.body).not.toContain(APP_SECRET);
  });

  it('connects a number: every Meta step, then the channel, two routes, templates and an audit entry', async () => {
    metaWorks(3);
    const o = await owner('Kesari Threads');
    const ids = nextIds();
    const res = await connect(o, ids, 'code-from-popup');
    expect(res.statusCode, res.body).toBe(201);
    const channel = res.json();
    expect(channel).toEqual({
      id: expect.any(String),
      type: 'whatsapp',
      name: 'Kesari Threads',
      status: 'connected',
      displayNumber: '+91 98123 45678',
      verifiedName: 'Kesari Threads',
      quality: 'GREEN',
      tier: 'TIER_1K',
      username: null,
      connectedAt: expect.any(String),
      // M1-26: health starts empty; the worker and the daily check fill it in.
      statusReason: null,
      lastWebhookAt: null,
      tokenExpiresAt: null,
      checkedAt: null,
    });

    // The Meta calls, in order, with the right parameters.
    expect(graph.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET oauth/access_token',
      `POST ${ids.phoneNumberId}/register`,
      `POST ${ids.wabaId}/subscribed_apps`,
      `GET ${ids.phoneNumberId}`,
      `GET ${ids.wabaId}/message_templates`,
      `GET ${ids.wabaId}/message_templates`,
      `GET ${ids.wabaId}/message_templates`,
    ]);
    const [exchange, register, subscribe] = graph.calls;
    expect(exchange!.query).toMatchObject({
      client_id: APP_ID,
      client_secret: APP_SECRET,
      code: 'code-from-popup',
    });
    expect(exchange!.version).toBe('v24.0');
    expect(register!.json).toMatchObject({
      messaging_product: 'whatsapp',
      pin: expect.stringMatching(/^\d{6}$/),
    });
    expect(register!.headers.authorization).toBe(`Bearer ${BUSINESS_TOKEN}`);
    expect(subscribe!.headers.authorization).toBe(`Bearer ${BUSINESS_TOKEN}`);
    // The token never travels in a URL.
    expect(graph.calls.every((c) => !JSON.stringify(c.query).includes(BUSINESS_TOKEN))).toBe(true);

    const stored = await rows(o.workspaceId);
    expect(stored.channels).toHaveLength(1);
    expect(stored.routes.map((r) => [r.external_type, r.external_id])).toEqual([
      ['wa_business_account', ids.wabaId],
      ['wa_phone_number', ids.phoneNumberId],
    ]);
    expect(stored.templates.map((r) => r.name)).toEqual([
      'order_update_0',
      'order_update_1',
      'order_update_2',
    ]);
    const audit = await adminQuery<{ action: string; target_id: string }>(
      t.db.adminUrl,
      `SELECT action, target_id FROM audit_logs WHERE tenant_id = $1 AND action = 'channel.connected'`,
      [o.workspaceId],
    );
    expect(audit).toEqual([{ action: 'channel.connected', target_id: channel.id }]);

    // The list shows it to any member.
    const list = await call('GET', '/v1/channels', await member(o, 'agent'));
    expect(list.statusCode).toBe(200);
    expect(list.json().channels).toEqual([channel]);
  });

  it('AC: token and PIN are stored encrypted and never returned by any endpoint or logged', async () => {
    metaWorks();
    logs.length = 0;
    const o = await owner('Secret Shop');
    const connected = await connect(o);
    expect(connected.statusCode).toBe(201);
    const pin = (graph.calls.find((c) => c.path.endsWith('/register'))!.json as { pin: string })
      .pin;

    const [row] = (await rows(o.workspaceId)).channels;
    expect(row!.credentials_enc).not.toContain(BUSINESS_TOKEN);
    expect(row!.credentials_enc).not.toContain(pin);
    expect(row!.credentials_enc.startsWith('v1.')).toBe(true);
    const opened = JSON.parse(createSecretBox(ENCRYPTION_KEY).open(row!.credentials_enc));
    expect(opened).toEqual({ accessToken: BUSINESS_TOKEN, pin });
    expect(JSON.stringify(row!.external_meta)).not.toContain(BUSINESS_TOKEN);

    const bodies = [
      connected.body,
      (await call('GET', '/v1/channels', o)).body,
      (await call('GET', '/v1/channels/whatsapp/config', o)).body,
    ];
    for (const body of bodies) {
      expect(body).not.toContain(BUSINESS_TOKEN);
      expect(body).not.toContain(`"${pin}"`);
      expect(body).not.toContain('credentials');
    }
    const all = logs.join('\n');
    expect(all).not.toContain(BUSINESS_TOKEN);
    expect(all).not.toContain(APP_SECRET);
    expect(all).not.toContain('popup-code');
  });

  it('AC: a second WhatsApp number is refused with PLAN_LIMIT_REACHED, without calling Meta', async () => {
    metaWorks();
    const o = await owner('One Number Shop');
    expect((await connect(o)).statusCode).toBe(201);
    graph.reset();
    metaWorks();
    const second = await connect(o);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('PLAN_LIMIT_REACHED');
    expect(second.json().error.message).toMatch(/1 WhatsApp number per workspace/);
    expect(graph.calls).toEqual([]);
    expect((await rows(o.workspaceId)).channels).toHaveLength(1);
  });

  it('refuses a number already connected to another workspace with CONFLICT, without calling Meta', async () => {
    metaWorks();
    const first = await owner('First Shop');
    const ids = nextIds();
    expect((await connect(first, ids)).statusCode).toBe(201);
    graph.reset();
    metaWorks();
    const other = await owner('Second Shop');
    const res = await connect(other, ids);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'CONFLICT',
      message: 'This number is already connected to a workspace.',
    });
    expect(graph.calls).toEqual([]);
    expect((await rows(other.workspaceId)).channels).toEqual([]);
  });

  describe('AC: a failure at any Meta step leaves no half-created channel', () => {
    const failures: [string, string | RegExp, string, number][] = [
      ['exchange', 'oauth/access_token', 'GET', 100],
      ['register', /^\d+\/register$/, 'POST', 133005],
      ['subscribe', /^\d+\/subscribed_apps$/, 'POST', 200],
      ['details', /^\d+$/, 'GET', 100],
      ['templates', /^\d+\/message_templates$/, 'GET', 4],
    ];
    for (const [step, path, method, code] of failures) {
      it(`at "${step}": 502 CHANNEL_CONNECT_FAILED in plain words, and zero rows`, async () => {
        metaWorks();
        graph.on(method, path, { status: 400, body: graphError(code, `(#${code}) Meta says no`) });
        const o = await owner(`Fail ${step}`);
        const res = await connect(o);
        expect(res.statusCode).toBe(502);
        const error = res.json().error;
        expect(error.code).toBe('CHANNEL_CONNECT_FAILED');
        expect(error.message).toContain('Nothing was saved.');
        expect(error.message).not.toContain('Meta says no'); // plain language, not Meta's raw text
        expect(error.details).toMatchObject({ step, metaCode: code, fbtraceId: 'AbCdEfFakeTrace' });
        const stored = await rows(o.workspaceId);
        expect(stored).toEqual({ channels: [], routes: [], templates: [] });
      });
    }

    it('explains the PIN conflict in words the owner can act on', async () => {
      metaWorks();
      graph.on('POST', /^\d+\/register$/, {
        status: 400,
        body: graphError(133005, 'PIN mismatch'),
      });
      const res = await connect(await owner('Pin Shop'));
      expect(res.json().error.message).toMatch(/two-step verification PIN/);
    });

    it('can connect again after a failure (Meta steps are safe to repeat)', async () => {
      metaWorks();
      graph.on('POST', /^\d+\/subscribed_apps$/, { status: 500, body: graphError(2, 'Temporary') });
      const o = await owner('Retry Shop');
      const ids = nextIds();
      expect((await connect(o, ids)).statusCode).toBe(502);
      graph.reset();
      metaWorks();
      expect((await connect(o, ids)).statusCode).toBe(201);
    });
  });

  describe('M1-26: health, Disconnect and Reconnect', () => {
    const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
      adminQuery<T>(t.db.adminUrl, text, params);
    const audits = (channelId: string) =>
      q<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
        [channelId],
      );
    const connected = async (name: string) => {
      metaWorks();
      const o = await owner(name);
      const ids = nextIds();
      const res = await connect(o, ids);
      expect(res.statusCode, res.body).toBe(201);
      graph.reset();
      return { o, ids, channelId: res.json<{ id: string }>().id };
    };
    const unsubscribeCalls = () =>
      graph.calls.filter((c) => c.method === 'DELETE' && c.path.endsWith('/subscribed_apps'));

    it('AC: the list and GET /:id/health return the reason, last message, expiry and check time', async () => {
      const { o, channelId } = await connected('Health Shop');
      await q(
        `UPDATE channels SET status = 'needs_attention', status_reason = 'token_invalid',
           last_webhook_at = '2026-12-20T09:00:00Z', token_expires_at = '2027-02-18T00:00:00Z',
           token_checked_at = '2026-12-20T03:17:00Z' WHERE id = $1`,
        [channelId],
      );
      const expected = {
        id: channelId,
        status: 'needs_attention',
        statusReason: 'token_invalid',
        lastWebhookAt: '2026-12-20T09:00:00.000Z',
        tokenExpiresAt: '2027-02-18T00:00:00.000Z',
        checkedAt: '2026-12-20T03:17:00.000Z',
        quality: 'GREEN',
        tier: 'TIER_1K',
      };
      const health = await call('GET', `/v1/channels/${channelId}/health`, o);
      expect(health.statusCode, health.body).toBe(200);
      expect(health.json()).toEqual(expected);
      const list = await call('GET', '/v1/channels', o);
      expect(list.json<{ channels: object[] }>().channels[0]).toMatchObject(expected);
      // Any member may read health, like the list.
      const agent = await member(o, 'agent');
      expect((await call('GET', `/v1/channels/${channelId}/health`, agent)).statusCode).toBe(200);
      expect((await call('GET', `/v1/channels/${randomUUID()}/health`, o)).statusCode).toBe(404);
    });

    it('AC: Disconnect removes the routes, unsubscribes the WABA, audits, and keeps history read-only', async () => {
      const { o, ids, channelId } = await connected('Disconnect Shop');
      const { conversationId } = await seedConversation(t.db.adminUrl, o.workspaceId, {
        channelId,
      });
      graph.on('DELETE', /^\d+\/subscribed_apps$/, { body: { success: true } });

      // An Agent may not disconnect.
      const agent = await member(o, 'agent');
      const refused = await call('DELETE', `/v1/channels/${channelId}`, agent);
      expect(refused.statusCode).toBe(403);
      expect(unsubscribeCalls()).toHaveLength(0);

      const res = await call('DELETE', `/v1/channels/${channelId}`, o);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        id: channelId,
        status: 'disconnected',
        statusReason: null,
      });
      expect((await rows(o.workspaceId)).routes).toEqual([]);
      expect(unsubscribeCalls()).toHaveLength(1);
      expect(unsubscribeCalls()[0]!.path).toBe(`${ids.wabaId}/subscribed_apps`);
      expect(unsubscribeCalls()[0]!.headers.authorization).toBe(`Bearer ${BUSINESS_TOKEN}`);
      expect(await audits(channelId)).toContainEqual(
        expect.objectContaining({
          action: 'channel.disconnected',
          metadata: { type: 'whatsapp', externalId: ids.phoneNumberId, unsubscribed: 'done' },
        }),
      );

      // History stays readable; sending is refused.
      const thread = await call('GET', `/v1/conversations/${conversationId}/messages`, o);
      expect(thread.statusCode).toBe(200);
      const send = await call(
        'POST',
        `/v1/conversations/${conversationId}/messages`,
        o,
        { text: 'Are you there?' },
        undefined,
        { 'idempotency-key': randomUUID() },
      );
      expect(send.statusCode).toBe(409);
      expect(send.json().error.code).toBe('CHANNEL_DISCONNECTED');

      // Disconnecting again changes nothing and calls Meta no more.
      expect((await call('DELETE', `/v1/channels/${channelId}`, o)).statusCode).toBe(200);
      expect(unsubscribeCalls()).toHaveLength(1);
      expect(
        (await audits(channelId)).filter((a) => a.action === 'channel.disconnected'),
      ).toHaveLength(1);
    });

    it('disconnects even when Meta refuses the unsubscribe (a revoked token)', async () => {
      const { o, channelId } = await connected('Revoked Shop');
      graph.on('DELETE', /^\d+\/subscribed_apps$/, {
        status: 401,
        body: graphError(190, 'Error validating access token'),
      });
      const res = await call('DELETE', `/v1/channels/${channelId}`, o);
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('disconnected');
      expect((await audits(channelId)).at(-1)!.metadata).toMatchObject({ unsubscribed: 'failed' });
      expect(logs.join('')).not.toContain(BUSINESS_TOKEN);
    });

    it('AC: Reconnect of a channel that needs attention keeps its id and history and stores the new token', async () => {
      const { o, ids, channelId } = await connected('Reconnect Shop');
      const { conversationId } = await seedConversation(t.db.adminUrl, o.workspaceId, {
        channelId,
      });
      await q(
        `UPDATE channels SET status = 'needs_attention', status_reason = 'token_invalid' WHERE id = $1`,
        [channelId],
      );
      const before = (await rows(o.workspaceId)).channels[0]!.credentials_enc;

      metaWorks();
      const res = await connect(o, ids, 'second-popup-code');
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json()).toMatchObject({ id: channelId, status: 'connected', statusReason: null });
      const after = await rows(o.workspaceId);
      expect(after.channels).toHaveLength(1);
      expect(after.channels[0]!.credentials_enc).not.toBe(before);
      expect(after.routes.map((r) => r.external_type)).toEqual([
        'wa_business_account',
        'wa_phone_number',
      ]);
      const [conversation] = await q<{ channel_id: string }>(
        `SELECT channel_id FROM conversations WHERE id = $1`,
        [conversationId],
      );
      expect(conversation!.channel_id).toBe(channelId);
      expect((await audits(channelId)).at(-1)!.action).toBe('channel.reconnected');
    });

    it('AC: Reconnect after Disconnect restores the routes; a revival over the limit is refused', async () => {
      const { o, ids, channelId } = await connected('Revive Shop');
      graph.on('DELETE', /^\d+\/subscribed_apps$/, { body: { success: true } });
      await call('DELETE', `/v1/channels/${channelId}`, o);

      metaWorks();
      const back = await connect(o, ids);
      expect(back.statusCode, back.body).toBe(201);
      expect(back.json()).toMatchObject({ id: channelId, status: 'connected' });
      expect((await rows(o.workspaceId)).routes).toHaveLength(2);

      // Disconnect again, connect another number (the disconnected one no longer counts), then
      // reviving the first would make two: refused before any Meta call.
      graph.reset();
      graph.on('DELETE', /^\d+\/subscribed_apps$/, { body: { success: true } });
      await call('DELETE', `/v1/channels/${channelId}`, o);
      metaWorks();
      expect((await connect(o)).statusCode).toBe(201);
      graph.reset();
      metaWorks();
      const over = await connect(o, ids);
      expect(over.statusCode).toBe(409);
      expect(over.json().error.code).toBe('PLAN_LIMIT_REACHED');
      expect(graph.calls).toEqual([]);
    });

    it('refuses to revive a number another workspace connected after the Disconnect', async () => {
      const { o, ids, channelId } = await connected('Lost Number Shop');
      graph.on('DELETE', /^\d+\/subscribed_apps$/, { body: { success: true } });
      await call('DELETE', `/v1/channels/${channelId}`, o);
      metaWorks();
      const other = await owner('New Owner Shop');
      expect((await connect(other, ids)).statusCode).toBe(201);
      graph.reset();
      metaWorks();
      const res = await connect(o, ids);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CONFLICT');
      expect(graph.calls).toEqual([]);
    });
  });

  describe('who may connect', () => {
    it('an Agent gets 403 for the config and the connect', async () => {
      const o = await owner('Agent Shop');
      const agent = await member(o, 'agent');
      for (const res of [
        await call('GET', '/v1/channels/whatsapp/config', agent),
        await connect(agent),
      ]) {
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('FORBIDDEN');
      }
      expect(graph.calls).toEqual([]);
    });

    it('an Admin can connect', async () => {
      metaWorks();
      const o = await owner('Admin Shop');
      expect((await connect(await member(o, 'admin'))).statusCode).toBe(201);
    });

    it('an unverified email gets EMAIL_NOT_VERIFIED before any Meta call', async () => {
      metaWorks();
      const res = await connect(await owner('Unverified Shop', false));
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('EMAIL_NOT_VERIFIED');
      expect(graph.calls).toEqual([]);
    });

    it('rejects ids that are not Meta ids', async () => {
      const res = await connect(await owner('Bad Ids Shop'), {
        phoneNumberId: '12ab',
        wabaId: '1',
      });
      expect(res.statusCode).toBe(422);
    });
  });

  describe('beta limits from the entitlements service (M1-31)', () => {
    it('AC: an admin raising the WhatsApp limit lets the second number connect at once', async () => {
      metaWorks();
      const o = await owner('Two Number Shop');
      expect((await connect(o)).statusCode).toBe(201);
      graph.reset();
      metaWorks();
      expect((await connect(o)).statusCode).toBe(409);

      const admin = await createTestAdmin(t, 'super_admin', ENCRYPTION_KEY);
      const { token } = await adminLogin(t, admin);
      const raised = await t.app.inject({
        method: 'POST',
        url: `/admin/tenants/${o.workspaceId}/limits`,
        payload: { limits: { whatsapp: 2 }, reason: 'Pilot shop with two stores' },
        headers: { authorization: `Bearer ${token}` },
      });
      expect(raised.statusCode, raised.body).toBe(200);

      // No wait: the admin write drops the cached limits.
      const second = await connect(o);
      expect(second.statusCode, second.body).toBe(201);
      graph.reset();
      metaWorks();
      const third = await connect(o);
      expect(third.statusCode).toBe(409);
      expect(third.json().error.message).toContain('2 WhatsApp numbers');
      const limits = await call('GET', '/v1/workspace/limits', o);
      expect(limits.json()).toMatchObject({ limits: { whatsapp: 2 }, usage: { whatsapp: 2 } });
    });
  });
});
