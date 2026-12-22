import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { metaSignature, openPageCredentials, PAGE_SUBSCRIBED_FIELDS } from '@setubandh/channels';
import { adminQuery, graphError, startFakeGraph, type FakeGraph } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createSecretBox } from '../src/core/crypto';
import { LOG_DESTINATION } from '../src/core/logging';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-24 connect Facebook Pages and Instagram, on real Postgres (RLS) and Valkey against a fake
// Graph API server.
const PASSWORD = 'correct horse battery staple';
const APP_ID = '1234567890';
const APP_SECRET = 'fake-app-secret-value';
const FBL_CONFIG_ID = '555000111';
const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const SHORT_TOKEN = 'EAAG-short-user-token-never-leak';
const USER_TOKEN = 'EAAG-long-user-token-never-leak';
const pageToken = (pageId: string) => `EAAG-page-token-${pageId}-never-leak`;

interface Actor {
  email: string;
  token: string;
  workspaceId: string;
}

interface PageSpec {
  id: string;
  name: string;
  ig?: { id: string; username: string };
  /** Omit the Page token (the person lacks a task that grants one). */
  noToken?: boolean;
}

let seq = 108000000000000;
const nextId = () => String(++seq);

describe('connect Facebook Pages and Instagram (requirements §10.3, FR-CH-02, FR-CH-03)', () => {
  let t: AuthTestApp;
  let graph: FakeGraph;
  let valkey: Redis;
  const logs: string[] = [];
  const capture = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });

  const ip = () => `10.91.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    actor: Actor | null,
    payload?: object,
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(actor
          ? { authorization: `Bearer ${actor.token}`, 'x-workspace-id': actor.workspaceId }
          : {}),
      },
    });
  const listPages = (actor: Actor, code = 'login-code') =>
    call('POST', '/v1/channels/facebook/pages', actor, { code });
  const connect = (actor: Actor, body: object) =>
    call('POST', '/v1/channels/facebook/connect', actor, body);

  async function login(email: string): Promise<string> {
    const res = await call('POST', '/v1/auth/login', null, { email, password: PASSWORD });
    return res.json<{ accessToken: string }>().accessToken;
  }

  async function owner(name: string): Promise<Actor> {
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      name,
      email,
      password: PASSWORD,
      workspaceName: name,
      acceptedTerms: true,
    });
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) });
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

  async function agent(of: Actor): Promise<Actor> {
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', of, { email, role: 'agent' });
    await call('POST', '/v1/auth/accept-invite', null, {
      token: t.outbox.tokenFor(email),
      name: 'Agent',
      password: PASSWORD,
    });
    return { email, token: await login(email), workspaceId: of.workspaceId };
  }

  /** Meta answers like it does for a person who manages `pages`. */
  function metaWorks(pages: PageSpec[]) {
    graph.on('GET', 'oauth/access_token', (c) => ({
      body: {
        access_token: c.query.grant_type === 'fb_exchange_token' ? USER_TOKEN : SHORT_TOKEN,
        token_type: 'bearer',
      },
    }));
    graph.on('GET', 'me/accounts', {
      body: {
        data: pages.map((p) => ({
          id: p.id,
          name: p.name,
          ...(p.noToken ? {} : { access_token: pageToken(p.id) }),
          ...(p.ig ? { instagram_business_account: p.ig } : {}),
        })),
        paging: { cursors: { after: 'end' } },
      },
    });
    graph.on('POST', /^\d+\/subscribed_apps$/, { body: { success: true } });
  }

  const page = (ig = true): PageSpec => {
    const id = nextId();
    return {
      id,
      name: `Page ${id}`,
      ...(ig ? { ig: { id: nextId(), username: `shop_${id.slice(-4)}` } } : {}),
    };
  };

  const channelRows = (workspaceId: string) =>
    adminQuery<{
      id: string;
      type: string;
      name: string;
      external_id: string;
      external_meta: Record<string, unknown>;
      credentials_enc: string;
    }>(t.db.adminUrl, 'SELECT * FROM channels WHERE tenant_id = $1 ORDER BY type', [workspaceId]);
  const routeRows = (workspaceId: string) =>
    adminQuery<{ external_type: string; external_id: string }>(
      t.db.adminUrl,
      'SELECT external_type, external_id FROM channel_routes WHERE tenant_id = $1 ORDER BY external_type',
      [workspaceId],
    );

  beforeAll(async () => {
    graph = await startFakeGraph();
    valkey = new Redis(inject('valkeyUrl'));
    t = await bootAuthApi({
      env: {
        META_APP_ID: APP_ID,
        META_APP_SECRET: APP_SECRET,
        META_FBL_CONFIG_ID: FBL_CONFIG_ID,
        META_GRAPH_BASE_URL: graph.url,
        ENCRYPTION_KEY,
      },
      override: (b) => b.overrideProvider(LOG_DESTINATION).useValue(capture),
    });
  }, 120_000);

  afterAll(async () => {
    await t?.close();
    await graph?.close();
    valkey?.disconnect();
  });

  beforeEach(() => graph.reset());

  it('gives Owners the public Facebook Login config, and refuses agents', async () => {
    const o = await owner('Config Page Shop');
    const res = await call('GET', '/v1/channels/facebook/config', o);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ appId: APP_ID, configId: FBL_CONFIG_ID });
    expect(res.body).not.toContain(APP_SECRET);
    const a = await agent(o);
    expect((await call('GET', '/v1/channels/facebook/config', a)).statusCode).toBe(403);
    expect((await listPages(a)).statusCode).toBe(403);
    expect((await connect(a, { sessionId: 'x'.repeat(22), pageIds: ['1'] })).statusCode).toBe(403);
  });

  it('AC: a Page and its Instagram account connect, and their webhooks reach the workspace', async () => {
    const withIg = page();
    const other = page();
    metaWorks([withIg, other]);
    const o = await owner('Kesari Pages');

    const listed = await listPages(o, 'code-from-facebook');
    expect(listed.statusCode, listed.body).toBe(200);
    const picker = listed.json<{ sessionId: string; pages: unknown[] }>();
    expect(picker.pages).toEqual([
      {
        pageId: withIg.id,
        name: withIg.name,
        state: 'available',
        instagram: { accountId: withIg.ig!.id, username: withIg.ig!.username, state: 'available' },
      },
      {
        pageId: other.id,
        name: other.name,
        state: 'available',
        instagram: { accountId: other.ig!.id, username: other.ig!.username, state: 'available' },
      },
    ]);
    // The exchange, then the long-lived token, then the Pages, all server side.
    const exchange = graph.calls.filter((c) => c.path === 'oauth/access_token');
    expect(exchange[0]!.query).toMatchObject({ client_id: APP_ID, code: 'code-from-facebook' });
    expect(exchange[1]!.query).toMatchObject({
      grant_type: 'fb_exchange_token',
      fb_exchange_token: SHORT_TOKEN,
    });
    expect(graph.calls.find((c) => c.path === 'me/accounts')!.headers.authorization).toBe(
      `Bearer ${USER_TOKEN}`,
    );

    graph.calls.length = 0;
    const res = await connect(o, {
      sessionId: picker.sessionId,
      pageIds: [withIg.id],
      instagramAccountIds: [withIg.ig!.id],
    });
    expect(res.statusCode, res.body).toBe(201);
    const { channels } = res.json<{ channels: Record<string, unknown>[] }>();
    expect(channels.map((c) => [c.type, c.name, c.username, c.status])).toEqual([
      ['messenger', withIg.name, null, 'connected'],
      ['instagram', `@${withIg.ig!.username}`, withIg.ig!.username, 'connected'],
    ]);

    // One subscription for the Page (Instagram receives through it), with the plan's fields.
    const subs = graph.calls.filter((c) => c.path.endsWith('/subscribed_apps'));
    expect(subs).toHaveLength(1);
    expect(subs[0]!.path).toBe(`${withIg.id}/subscribed_apps`);
    expect(subs[0]!.query.subscribed_fields).toBe(PAGE_SUBSCRIBED_FIELDS.join(','));
    expect(subs[0]!.headers.authorization).toBe(`Bearer ${pageToken(withIg.id)}`);

    const rows = await channelRows(o.workspaceId);
    expect(rows.map((r) => [r.type, r.external_id, r.external_meta])).toEqual([
      ['instagram', withIg.ig!.id, { pageId: withIg.id, username: withIg.ig!.username }],
      ['messenger', withIg.id, { pageId: withIg.id }],
    ]);
    const box = createSecretBox(ENCRYPTION_KEY);
    for (const r of rows) {
      expect(r.credentials_enc).not.toContain('EAAG');
      expect(openPageCredentials(box, r.credentials_enc)).toEqual({
        pageAccessToken: pageToken(withIg.id),
      });
    }
    expect(await routeRows(o.workspaceId)).toEqual([
      { external_type: 'fb_page', external_id: withIg.id },
      { external_type: 'ig_account', external_id: withIg.ig!.id },
    ]);
    const audit = await adminQuery<{ action: string }>(
      t.db.adminUrl,
      `SELECT action FROM audit_logs WHERE tenant_id = $1 AND action = 'channel.connected'`,
      [o.workspaceId],
    );
    expect(audit).toHaveLength(2);

    // The session is single use.
    const again = await connect(o, { sessionId: picker.sessionId, pageIds: [other.id] });
    expect(again.statusCode).toBe(422);
    expect(again.json().error.details.fields.sessionId).toBe(
      'This sign-in has expired. Connect again.',
    );

    // A signed `page` and `instagram` delivery is stored routed to this workspace.
    for (const [object, id] of [
      ['page', withIg.id],
      ['instagram', withIg.ig!.id],
    ] as const) {
      const body = JSON.stringify({ object, entry: [{ id, time: Date.now(), messaging: [] }] });
      const hook = await t.app.inject({
        method: 'POST',
        url: '/webhooks/meta',
        payload: body,
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': metaSignature(body, APP_SECRET),
        },
      });
      expect(hook.statusCode).toBe(200);
      const [event] = await adminQuery<{ tenant_id: string | null }>(
        t.db.adminUrl,
        `SELECT tenant_id FROM webhook_events WHERE payload->>'object' = $1
           AND payload->'entry'->0->>'id' = $2`,
        [object, id],
      );
      expect(event?.tenant_id).toBe(o.workspaceId);
    }

    // The picker now shows them as connected here, and the list endpoint returns them.
    metaWorks([withIg]);
    const relisted = await listPages(o);
    expect(relisted.json().pages[0]).toMatchObject({
      state: 'connected_here',
      instagram: { state: 'connected_here' },
    });
    const list = await call('GET', '/v1/channels', o);
    const types = list.json<{ channels: { type: string }[] }>().channels.map((c) => c.type);
    expect(types.sort()).toEqual(['instagram', 'messenger']);
  });

  it('AC: a Page without an Instagram professional account answers null, and its Messenger still connects', async () => {
    const plain = page(false);
    const hidden = { ...page(false), noToken: true };
    metaWorks([plain, hidden]);
    const o = await owner('Plain Page Cafe');
    const listed = await listPages(o);
    expect(listed.statusCode).toBe(200);
    // A Page without a token cannot be messaged by us, so it is not offered.
    expect(listed.json().pages).toEqual([
      { pageId: plain.id, name: plain.name, state: 'available', instagram: null },
    ]);
    const res = await connect(o, { sessionId: listed.json().sessionId, pageIds: [plain.id] });
    expect(res.statusCode, res.body).toBe(201);
    expect((await channelRows(o.workspaceId)).map((r) => r.type)).toEqual(['messenger']);
  });

  it('refuses ids outside the session, an empty choice, and a session of another workspace', async () => {
    const p = page();
    metaWorks([p]);
    const o = await owner('Session Shop');
    const { sessionId } = (await listPages(o)).json<{ sessionId: string }>();

    const foreignId = await connect(o, { sessionId, pageIds: [nextId()] });
    expect(foreignId.statusCode).toBe(422);
    expect(foreignId.json().error.details.fields.pageIds).toBeDefined();
    const empty = await connect(o, { sessionId, pageIds: [], instagramAccountIds: [] });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error.details.fields.pageIds).toBe(
      'Choose at least one Page or Instagram account.',
    );

    const stranger = await owner('Stranger Shop');
    const stolen = await connect(stranger, { sessionId, pageIds: [p.id] });
    expect(stolen.statusCode).toBe(422);
    expect(stolen.json().error.details.fields.sessionId).toBeDefined();
    expect(await channelRows(stranger.workspaceId)).toEqual([]);
    expect(graph.calls.some((c) => c.path.endsWith('/subscribed_apps'))).toBe(false);
  });

  it('refuses a third Page with PLAN_LIMIT_REACHED before any Meta call', async () => {
    const pages = [page(false), page(false), page(false)];
    metaWorks(pages);
    const o = await owner('Limit Pages');
    const first = (await listPages(o)).json<{ sessionId: string }>();
    expect(
      (await connect(o, { sessionId: first.sessionId, pageIds: [pages[0]!.id, pages[1]!.id] }))
        .statusCode,
    ).toBe(201);

    const second = (await listPages(o)).json<{ sessionId: string }>();
    graph.calls.length = 0;
    const res = await connect(o, { sessionId: second.sessionId, pageIds: [pages[2]!.id] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('PLAN_LIMIT_REACHED');
    expect(res.json().error.message).toContain('2 Facebook Pages');
    expect(graph.calls).toEqual([]);
  });

  it('refuses a Page another workspace has connected, and stores nothing', async () => {
    const shared = page();
    metaWorks([shared]);
    const first = await owner('First Owner');
    const s1 = (await listPages(first)).json<{ sessionId: string }>();
    expect(
      (await connect(first, { sessionId: s1.sessionId, pageIds: [shared.id] })).statusCode,
    ).toBe(201);

    const second = await owner('Second Owner');
    const listed = await listPages(second);
    expect(listed.json().pages[0]).toMatchObject({
      state: 'connected_elsewhere',
      instagram: { state: 'available' },
    });
    const res = await connect(second, {
      sessionId: listed.json().sessionId,
      pageIds: [shared.id],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe('This Page is already connected to a workspace.');
    expect(await channelRows(second.workspaceId)).toEqual([]);
  });

  describe('M1-26: Disconnect and Reconnect', () => {
    const unsubscribeCalls = () =>
      graph.calls.filter((c) => c.method === 'DELETE' && c.path.endsWith('/subscribed_apps'));
    const connectBoth = async (name: string) => {
      const p = page();
      metaWorks([p]);
      const o = await owner(name);
      const s1 = (await listPages(o)).json<{ sessionId: string }>();
      const res = await connect(o, {
        sessionId: s1.sessionId,
        pageIds: [p.id],
        instagramAccountIds: [p.ig!.id],
      });
      expect(res.statusCode, res.body).toBe(201);
      const rows = await channelRows(o.workspaceId);
      const messenger = rows.find((r) => r.type === 'messenger')!.id;
      const instagram = rows.find((r) => r.type === 'instagram')!.id;
      graph.reset();
      metaWorks([p]);
      graph.on('DELETE', /^\d+\/subscribed_apps$/, { body: { success: true } });
      return { o, p, messenger, instagram };
    };

    it('AC: the Page is unsubscribed only when neither its Messenger nor its Instagram channel is live', async () => {
      const { o, p, messenger, instagram } = await connectBoth('Unsubscribe Page');
      expect((await call('DELETE', `/v1/channels/${instagram}`, o)).statusCode).toBe(200);
      // Messenger still uses the Page: its webhooks stay.
      expect(unsubscribeCalls()).toHaveLength(0);
      expect((await routeRows(o.workspaceId)).map((r) => r.external_type)).toEqual(['fb_page']);

      expect((await call('DELETE', `/v1/channels/${messenger}`, o)).statusCode).toBe(200);
      expect(unsubscribeCalls()).toHaveLength(1);
      expect(unsubscribeCalls()[0]!.path).toBe(`${p.id}/subscribed_apps`);
      expect(unsubscribeCalls()[0]!.headers.authorization).toBe(`Bearer ${pageToken(p.id)}`);
      expect(await routeRows(o.workspaceId)).toEqual([]);
    });

    it('AC: the picker offers disconnected and broken channels as reconnect, and connecting keeps their ids', async () => {
      const { o, p, messenger, instagram } = await connectBoth('Reconnect Page');
      await call('DELETE', `/v1/channels/${instagram}`, o);
      await adminQuery(
        t.db.adminUrl,
        `UPDATE channels SET status = 'needs_attention', status_reason = 'token_invalid' WHERE id = $1`,
        [messenger],
      );

      const listed = await listPages(o);
      expect(listed.json().pages[0]).toMatchObject({
        pageId: p.id,
        state: 'reconnect',
        instagram: { accountId: p.ig!.id, state: 'reconnect' },
      });
      const res = await connect(o, {
        sessionId: listed.json().sessionId,
        pageIds: [p.id],
        instagramAccountIds: [p.ig!.id],
      });
      expect(res.statusCode, res.body).toBe(201);
      const back = res.json<{ channels: { id: string; status: string; statusReason: null }[] }>();
      expect(back.channels.map((c) => c.id).sort()).toEqual([messenger, instagram].sort());
      expect(back.channels.every((c) => c.status === 'connected' && c.statusReason === null)).toBe(
        true,
      );
      expect(await channelRows(o.workspaceId)).toHaveLength(2);
      expect((await routeRows(o.workspaceId)).map((r) => r.external_type)).toEqual([
        'fb_page',
        'ig_account',
      ]);
      const actions = await adminQuery<{ action: string }>(
        t.db.adminUrl,
        `SELECT action FROM audit_logs WHERE target_id = ANY($1) AND action = 'channel.reconnected'`,
        [[messenger, instagram]],
      );
      expect(actions).toHaveLength(2);
    });

    it('a connected channel is still connected_here, and cannot be connected twice', async () => {
      const { o, p } = await connectBoth('Still Connected Page');
      const listed = await listPages(o);
      expect(listed.json().pages[0]).toMatchObject({
        state: 'connected_here',
        instagram: { state: 'connected_here' },
      });
      const res = await connect(o, { sessionId: listed.json().sessionId, pageIds: [p.id] });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CONFLICT');
    });
  });

  it('a Meta failure while subscribing stores nothing and names the step', async () => {
    const p = page();
    metaWorks([p]);
    graph.on('POST', /^\d+\/subscribed_apps$/, {
      status: 403,
      body: graphError(200, 'Permissions error'),
    });
    const o = await owner('Failing Page');
    const { sessionId } = (await listPages(o)).json<{ sessionId: string }>();
    const res = await connect(o, { sessionId, pageIds: [p.id], instagramAccountIds: [p.ig!.id] });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatchObject({
      code: 'CHANNEL_CONNECT_FAILED',
      details: { step: 'subscribe', metaCode: 200 },
    });
    expect(res.json().error.message).toContain('Nothing was saved.');
    expect(await channelRows(o.workspaceId)).toEqual([]);
    expect(await routeRows(o.workspaceId)).toEqual([]);
  });

  it('an expired login code answers in plain language', async () => {
    graph.on('GET', 'oauth/access_token', { status: 400, body: graphError(100, 'Invalid code') });
    const o = await owner('Expired Code');
    const res = await listPages(o);
    expect(res.statusCode).toBe(502);
    expect(res.json().error.details.step).toBe('exchange');
    expect(res.json().error.message).toBe(
      'The Facebook sign-in has expired. Connect again. Nothing was saved.',
    );
  });

  it('never returns or logs a token, and keeps only sealed data in Valkey', async () => {
    const p = page();
    metaWorks([p]);
    const o = await owner('Secret Page');
    const listed = await listPages(o);
    const { sessionId } = listed.json<{ sessionId: string }>();
    const stored = await valkey.get(`fbconnect:${sessionId}`);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain('EAAG');
    expect(stored).not.toContain(p.name);
    expect(await valkey.ttl(`fbconnect:${sessionId}`)).toBeGreaterThan(14 * 60);
    const res = await connect(o, { sessionId, pageIds: [p.id], instagramAccountIds: [p.ig!.id] });
    for (const body of [listed.body, res.body, (await call('GET', '/v1/channels', o)).body]) {
      expect(body).not.toContain('EAAG');
    }
    expect(logs.join('')).not.toContain('EAAG');
    expect(logs.join('')).not.toContain('login-code');
  });
});
