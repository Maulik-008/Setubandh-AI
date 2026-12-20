import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ChannelSendError,
  exchangeCode,
  exchangeLongLivedUserToken,
  getPhoneNumberDetails,
  GraphClient,
  isValidMetaSignature,
  listManagedPages,
  listMessageTemplates,
  MetaApiError,
  PAGE_SUBSCRIBED_FIELDS,
  parseWhatsAppWebhook,
  registerPhoneNumber,
  subscribeApp,
  subscribePage,
  WhatsAppSender,
} from '@setubandh/channels';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startMetaSandbox, type MetaSandbox } from '../src/index';

// The sandbox is only useful if the app's real Meta code works against it unchanged, so this
// drives it with the production onboarding functions, sender and webhook parser.

const APP_ID = '1234567890';
const APP_SECRET = 'sandbox-app-secret-for-tests';

interface Received {
  validSignature: boolean;
  body: unknown;
}

let hooks: Server;
let hooksUrl: string;
const received: Received[] = [];
let sandbox: MetaSandbox;
let graph: GraphClient;

beforeAll(async () => {
  hooks = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      received.push({
        validSignature:
          req.url === '/webhooks/meta' &&
          isValidMetaSignature(raw, req.headers['x-hub-signature-256'] as string, APP_SECRET),
        body: JSON.parse(raw.toString('utf8')) as unknown,
      });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((r) => hooks.listen(0, '127.0.0.1', r));
  hooksUrl = `http://127.0.0.1:${(hooks.address() as AddressInfo).port}`;
  sandbox = await startMetaSandbox({
    port: 0,
    appId: APP_ID,
    appSecret: APP_SECRET,
    hooksUrl,
    stateDir: null,
    facebookConfigId: '200000000000003',
    statusDelaysMs: { sent: 10, delivered: 30 },
  });
  graph = new GraphClient({ baseUrl: sandbox.url, version: 'v24.0' });
});

afterEach(() => {
  received.length = 0;
});

afterAll(async () => {
  await sandbox.close();
  await new Promise<void>((r) => hooks.close(() => r()));
});

/** What the Embedded Signup popup does when the person clicks "Connect number". */
async function popupConnect(): Promise<{ code: string; wabaId: string; phoneNumberId: string }> {
  const res = await fetch(`${sandbox.url}/dialog/embedded-signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ businessName: 'Demo Boutique', displayNumber: '+91 90000 11111' }),
  });
  return (await res.json()) as { code: string; wabaId: string; phoneNumberId: string };
}

async function connect() {
  const assets = await popupConnect();
  const { accessToken } = await exchangeCode(graph, {
    appId: APP_ID,
    appSecret: APP_SECRET,
    code: assets.code,
  });
  return { ...assets, accessToken };
}

async function until<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
}

describe('Meta sandbox: Embedded Signup with the production onboarding code', () => {
  it('runs exchange, register, subscribe, details and templates', async () => {
    const { accessToken, wabaId, phoneNumberId } = await connect();
    await registerPhoneNumber(graph, accessToken, phoneNumberId, '123456');
    await subscribeApp(graph, accessToken, wabaId);
    const details = await getPhoneNumberDetails(graph, accessToken, phoneNumberId);
    expect(details).toEqual({
      displayNumber: '+91 90000 11111',
      verifiedName: 'Demo Boutique',
      quality: 'GREEN',
      tier: 'TIER_1K',
    });
    const templates = await listMessageTemplates(graph, accessToken, wabaId);
    expect(templates.map((t) => [t.name, t.status])).toEqual([
      ['hello_world', 'APPROVED'],
      ['order_update', 'APPROVED'],
      ['festive_offer', 'PENDING'],
    ]);
    expect(sandbox.state.phone(phoneNumberId)).toMatchObject({
      registered: true,
      subscribed: true,
    });
  });

  it('refuses a code twice, a wrong app secret and an unknown token, as Meta does', async () => {
    const assets = await popupConnect();
    await exchangeCode(graph, { appId: APP_ID, appSecret: APP_SECRET, code: assets.code });
    await expect(
      exchangeCode(graph, { appId: APP_ID, appSecret: APP_SECRET, code: assets.code }),
    ).rejects.toBeInstanceOf(MetaApiError);
    await expect(
      exchangeCode(graph, { appId: APP_ID, appSecret: 'wrong', code: 'x' }),
    ).rejects.toBeInstanceOf(MetaApiError);
    await expect(
      getPhoneNumberDetails(graph, 'not-a-token', assets.phoneNumberId),
    ).rejects.toMatchObject({ code: 190 });
  });
});

describe('Meta sandbox: Facebook Login for Pages and Instagram (M1-24)', () => {
  it('runs exchange, extend, Pages and Page subscription with the production code', async () => {
    const { code } = (await (
      await fetch(`${sandbox.url}/dialog/facebook-login`, { method: 'POST' })
    ).json()) as { code: string };
    const credentials = { appId: APP_ID, appSecret: APP_SECRET };
    const short = await exchangeCode(graph, { ...credentials, code });
    const long = await exchangeLongLivedUserToken(graph, {
      ...credentials,
      token: short.accessToken,
    });
    const pages = await listManagedPages(graph, long.accessToken);
    expect(pages.map((p) => [p.name, p.instagram?.username ?? null])).toEqual([
      ['Sandbox Boutique', 'sandbox.boutique'],
      ['Sandbox Café', null],
    ]);
    const boutique = pages[0]!;
    await subscribePage(graph, boutique.accessToken!, boutique.pageId);
    expect(sandbox.state.page(boutique.pageId)!.subscribedFields).toEqual([
      ...PAGE_SUBSCRIBED_FIELDS,
    ]);

    // A Page token manages only its Page, and cannot reach WhatsApp; a user token cannot extend twice.
    await expect(
      subscribePage(graph, boutique.accessToken!, pages[1]!.pageId),
    ).rejects.toMatchObject({ code: 200 });
    await expect(getPhoneNumberDetails(graph, boutique.accessToken!, '123')).rejects.toMatchObject({
      code: 200,
    });
    await expect(
      exchangeLongLivedUserToken(graph, { ...credentials, token: boutique.accessToken! }),
    ).rejects.toMatchObject({ code: 190 });
  });

  it('the fake SDK opens Facebook Login for the Pages configuration, Embedded Signup otherwise', async () => {
    const sdk = await (await fetch(`${sandbox.url}/sdk.js`)).text();
    expect(sdk).toContain('"200000000000003"');
    expect(sdk).toContain("'facebook-login'");
    const page = await (await fetch(`${sandbox.url}/dialog/facebook-login`)).text();
    expect(page).toContain('Sandbox Boutique');
    expect(page).toContain('no Instagram professional account');
  });
});

describe('Meta sandbox: messages', () => {
  it('delivers signed inbound webhooks that the production parser understands', async () => {
    const { phoneNumberId } = await connect();
    const customer = { waId: '919876543210', name: 'Riya Sharma' };
    for (const kind of ['text', 'image', 'voice', 'document', 'location'] as const) {
      const { status } = await sandbox.sendInbound({ phoneNumberId, customer, kind, text: 'Hi' });
      expect(status, kind).toBe(200);
    }
    expect(received.every((r) => r.validSignature)).toBe(true);
    const events = received.flatMap((r) => parseWhatsAppWebhook(r.body));
    expect(events.map((e) => (e.kind === 'message' ? e.content.type : e.kind))).toEqual([
      'text',
      'image',
      'audio',
      'document',
      'location',
    ]);
    expect(events[0]).toMatchObject({
      kind: 'message',
      phoneNumberId,
      from: '919876543210',
      profileName: 'Riya Sharma',
      content: { type: 'text', text: 'Hi' },
    });
  });

  it('serves inbound media through the Graph API with the token, like Meta', async () => {
    const { phoneNumberId, accessToken } = await connect();
    const { message } = await sandbox.sendInbound({
      phoneNumberId,
      customer: { waId: '919812345678' },
      kind: 'image',
    });
    const lookup = (await (
      await fetch(`${sandbox.url}/v24.0/${message.mediaId}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      })
    ).json()) as { url: string; mime_type: string };
    expect(lookup.mime_type).toBe('image/png');
    const noToken = await fetch(lookup.url);
    expect(noToken.status).toBe(401);
    const file = await fetch(lookup.url, { headers: { authorization: `Bearer ${accessToken}` } });
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  });

  it('accepts sends from the production sender and reports sent, delivered and read', async () => {
    const { phoneNumberId, accessToken } = await connect();
    const sender = new WhatsAppSender(graph, { phoneNumberId, accessToken });
    const text = await sender.sendText('919876543210', 'Yes, size M is in stock.');
    const template = await sender.sendTemplate('919876543210', {
      name: 'order_update',
      language: 'en',
      variables: { '1': 'Riya', '2': '#1042' },
    });
    const image = await sender.sendMedia('919876543210', {
      kind: 'image',
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/png',
      caption: 'Here it is',
    });
    const statusOf = (id: string, status: string) =>
      received
        .flatMap((r) => parseWhatsAppWebhook(r.body))
        .find((e) => e.kind === 'status' && e.externalId === id && e.status === status);
    // Wait for all three: the statuses are timers, and slow CI runners fire them late.
    for (const sent of [text, template, image])
      await until(() => statusOf(sent.externalId, 'delivered'));
    expect(statusOf(text.externalId, 'sent')).toBeDefined();
    expect(await sandbox.markReadByCustomer(phoneNumberId, '919876543210')).toBe(3);
    expect(statusOf(text.externalId, 'read')).toBeDefined();
    const outbound = sandbox.state.data.messages.filter(
      (m) => m.direction === 'out' && m.phoneNumberId === phoneNumberId,
    );
    expect(outbound.map((m) => [m.type, m.text])).toEqual([
      ['text', 'Yes, size M is in stock.'],
      ['template', 'Template: order_update'],
      ['image', 'Here it is'],
    ]);
  });

  it('fails the next send with the chosen Meta error, mapped by the production table', async () => {
    const { phoneNumberId, accessToken } = await connect();
    const sender = new WhatsAppSender(graph, { phoneNumberId, accessToken });
    await fetch(`${sandbox.url}/api/fail-next`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 131047 }),
    });
    const error = await sender.sendText('919876543210', 'Late reply').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChannelSendError);
    expect((error as ChannelSendError).error.code).toBe(131047);
    // Only the next send fails.
    await expect(sender.sendText('919876543210', 'Again')).resolves.toMatchObject({
      externalId: expect.stringMatching(/^wamid\./),
    });
  });

  it('redelivers the same message id when asked (duplicate webhooks)', async () => {
    const { phoneNumberId } = await connect();
    const customer = { waId: '919876543210' };
    const first = await sandbox.sendInbound({
      phoneNumberId,
      customer,
      kind: 'text',
      text: 'Once',
    });
    await sandbox.sendInbound({
      phoneNumberId,
      customer,
      kind: 'text',
      text: 'Once',
      id: first.message.id,
    });
    const ids = received
      .flatMap((r) => parseWhatsAppWebhook(r.body))
      // Earlier tests' delayed status webhooks can arrive meanwhile: count messages only.
      .flatMap((e) => (e.kind === 'message' ? [e.externalId] : []));
    expect(ids).toEqual([first.message.id, first.message.id]);
    expect(sandbox.state.data.messages.filter((m) => m.id === first.message.id)).toHaveLength(1);
  });
});

describe('Meta sandbox: browser pieces', () => {
  it('serves the fake SDK pointing at itself, and the popup and simulator pages', async () => {
    const sdkResponse = await fetch(`${sandbox.url}/sdk.js`);
    expect(sdkResponse.headers.get('access-control-allow-origin')).toBe('*');
    const sdk = await sdkResponse.text();
    expect(sdk).toContain(JSON.stringify(sandbox.url));
    expect(sdk).toContain('window.FB');
    const popup = await (await fetch(`${sandbox.url}/dialog/embedded-signup`)).text();
    expect(popup).toContain('WA_EMBEDDED_SIGNUP');
    expect(popup).toContain('Sandbox, not Meta');
    const simulator = await fetch(`${sandbox.url}/`);
    expect(simulator.headers.get('content-type')).toContain('text/html');
  });
});
