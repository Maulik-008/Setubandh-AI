import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ChannelSendError,
  downloadMetaCdnMedia,
  exchangeCode,
  exchangeLongLivedUserToken,
  getPhoneNumberDetails,
  GraphClient,
  isValidMetaSignature,
  listManagedPages,
  listMessageTemplates,
  MetaApiError,
  MetaMessagingSender,
  PAGE_SUBSCRIBED_FIELDS,
  parseInstagramWebhook,
  parseMessengerWebhook,
  parseWhatsAppWebhook,
  registerPhoneNumber,
  subscribeApp,
  subscribePage,
  debugToken,
  tokenProblem,
  unsubscribeApp,
  unsubscribePage,
  WhatsAppSender,
} from '@setubandh/channels';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { scopedId, startMetaSandbox, type MetaSandbox } from '../src/index';

// The sandbox is only useful if the app's real Meta code works against it unchanged, so this
// drives it with the production onboarding functions, sender and webhook parser.

const APP_ID = '1234567890';
const APP_SECRET = 'sandbox-app-secret-for-tests';

/** The simulator's "Revoke the app's token" button. */
const revoke = (body: object) =>
  fetch(`${sandbox.url}/api/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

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

describe('Meta sandbox: Messenger and Instagram (M1-25)', () => {
  /** Connect the Boutique Page (with its Instagram account) the way the app does. */
  async function connectPage(): Promise<{
    pageId: string;
    igId: string;
    pageToken: string;
    cafeId: string;
  }> {
    const { code } = (await (
      await fetch(`${sandbox.url}/dialog/facebook-login`, { method: 'POST' })
    ).json()) as { code: string };
    const short = await exchangeCode(graph, { appId: APP_ID, appSecret: APP_SECRET, code });
    const pages = await listManagedPages(graph, short.accessToken);
    const boutique = pages.find((p) => p.instagram)!;
    await subscribePage(graph, boutique.accessToken!, boutique.pageId);
    received.length = 0;
    return {
      pageId: boutique.pageId,
      igId: boutique.instagram!.accountId,
      pageToken: boutique.accessToken!,
      cafeId: pages.find((p) => !p.instagram)!.pageId,
    };
  }

  const riya = { waId: '919876543210', name: 'Riya Sharma' };

  /** Bodies for one object: timers from earlier WhatsApp tests can still post statuses. */
  const page = () => received.filter((r) => (r.body as { object: string }).object === 'page');
  const ig = () => received.filter((r) => (r.body as { object: string }).object === 'instagram');

  async function waitFor(get: () => Received[], count: number): Promise<void> {
    for (let i = 0; i < 100 && get().length < count; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('delivers signed Messenger and Instagram webhooks that the production parsers understand', async () => {
    const { pageId, igId } = await connectPage();
    for (const kind of ['text', 'image', 'voice', 'document', 'unsupported'] as const) {
      const { status } = await sandbox.sendMessagingInbound({
        channel: 'messenger',
        assetId: pageId,
        customer: riya,
        kind,
        text: 'Hi',
      });
      expect(status, kind).toBe(200);
    }
    const messenger = page().flatMap((r) => parseMessengerWebhook(r.body));
    expect(messenger.map((e) => (e.kind === 'message' ? e.content.type : e.kind))).toEqual([
      'text',
      'image',
      'audio',
      'document',
      'unsupported',
    ]);
    expect(messenger[0]).toMatchObject({
      kind: 'message',
      channel: 'messenger',
      assetId: pageId,
      from: scopedId(pageId, riya.waId),
      content: { type: 'text', text: 'Hi' },
    });

    received.length = 0;
    for (const kind of ['story_reply', 'story_mention', 'share'] as const) {
      await sandbox.sendMessagingInbound({
        channel: 'instagram',
        assetId: igId,
        customer: riya,
        kind,
      });
    }
    expect([...page(), ...ig()].every((r) => r.validSignature)).toBe(true);
    const instagram = ig().flatMap((r) => parseInstagramWebhook(r.body));
    expect(instagram.map((e) => (e.kind === 'message' ? e.content.type : e.kind))).toEqual([
      'story_reply',
      'story_mention',
      'shared_post',
    ]);
    // The same customer has a different scoped id on each account, as on Meta.
    expect(instagram[0]).toMatchObject({ assetId: igId, from: scopedId(igId, riya.waId) });
    expect(scopedId(igId, riya.waId)).not.toBe(scopedId(pageId, riya.waId));

    // Media URLs work without a token, like Meta's CDN links, for the production downloader.
    const mention = instagram[1]!;
    const url =
      mention.kind === 'message' && mention.content.type === 'story_mention'
        ? mention.content.storyUrl!
        : '';
    const file = await downloadMetaCdnMedia({ url, maxBytes: 1_000_000 });
    expect(file.mime).toBe('image/png');
  });

  it('refuses an unsubscribed Page and kinds the channel does not have', async () => {
    const { igId, cafeId } = await connectPage();
    sandbox.state.page(cafeId)!.subscribedFields = [];
    await expect(
      sandbox.sendMessagingInbound({
        channel: 'messenger',
        assetId: cafeId,
        customer: riya,
        kind: 'text',
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      sandbox.sendMessagingInbound({
        channel: 'instagram',
        assetId: igId,
        customer: riya,
        kind: 'document',
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect([...page(), ...ig()]).toHaveLength(0);
  });

  it('accepts sends and profile lookups from the production sender, then echoes, delivers and reads', async () => {
    const { pageId, igId, pageToken } = await connectPage();
    const psid = scopedId(pageId, riya.waId);
    const messenger = new MetaMessagingSender(graph, {
      channel: 'messenger',
      pageId,
      accessToken: pageToken,
    });
    await expect(messenger.profile(psid)).resolves.toEqual({ name: 'Riya Sharma', username: null });
    const text = await messenger.sendText(psid, 'Yes, size M is in stock.');
    const image = await messenger.sendMedia(psid, {
      kind: 'image',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mime: 'image/png',
      filename: 'photo.png',
    });
    await waitFor(page, 4); // two echoes and two deliveries
    const events = page().flatMap((r) => parseMessengerWebhook(r.body));
    const echoes = events.filter((e) => e.kind === 'echo');
    expect(echoes.map((e) => [e.externalId, e.appId])).toEqual([
      [text.externalId, APP_ID],
      [image.externalId, APP_ID],
    ]);
    expect(events.filter((e) => e.kind === 'delivery').flatMap((e) => e.externalIds)).toEqual([
      text.externalId,
      image.externalId,
    ]);
    expect(sandbox.state.message(text.externalId)).toMatchObject({
      channel: 'messenger',
      direction: 'out',
      status: 'delivered',
    });

    received.length = 0;
    expect(await sandbox.markReadByCustomer(pageId, riya.waId, 'messenger')).toBe(2);
    const read = page().flatMap((r) => parseMessengerWebhook(r.body));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ kind: 'read', customer: psid });

    // Instagram: profile with username, no delivery reports, read names the last message.
    const igsid = scopedId(igId, riya.waId);
    const instagram = new MetaMessagingSender(graph, {
      channel: 'instagram',
      pageId,
      accessToken: pageToken,
    });
    await expect(instagram.profile(igsid)).resolves.toEqual({
      name: 'Riya Sharma',
      username: 'riya.sharma',
    });
    received.length = 0;
    const igText = await instagram.sendText(igsid, 'Hello from the boutique');
    await waitFor(ig, 1);
    await new Promise((r) => setTimeout(r, 60));
    const igEvents = ig().flatMap((r) => parseInstagramWebhook(r.body));
    expect(igEvents.map((e) => e.kind)).toEqual(['echo']);
    received.length = 0;
    await sandbox.markReadByCustomer(igId, riya.waId, 'instagram');
    expect(ig().flatMap((r) => parseInstagramWebhook(r.body))[0]).toMatchObject({
      kind: 'read',
      externalId: igText.externalId,
    });

    // A recipient the Page does not know is refused as Meta does.
    await expect(messenger.sendText('1234567890123456', 'Hi')).rejects.toBeInstanceOf(
      ChannelSendError,
    );
  });

  it("a reply typed in Meta's own inbox arrives as an echo with no app id", async () => {
    const { pageId } = await connectPage();
    const { message, status } = await sandbox.replyFromMetaInbox({
      channel: 'messenger',
      assetId: pageId,
      customer: riya.waId,
      text: 'Typed in Business Suite',
    });
    expect(status).toBe(200);
    const [event] = page().flatMap((r) => parseMessengerWebhook(r.body));
    expect(event).toMatchObject({
      kind: 'echo',
      externalId: message.id,
      appId: null,
      to: scopedId(pageId, riya.waId),
      content: { type: 'text', text: 'Typed in Business Suite' },
    });
  });

  it('fails the next Messenger send with the chosen code, mapped by the production table', async () => {
    const { pageId, pageToken } = await connectPage();
    const sender = new MetaMessagingSender(graph, {
      channel: 'messenger',
      pageId,
      accessToken: pageToken,
    });
    await fetch(`${sandbox.url}/api/fail-next`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 551 }),
    });
    await expect(sender.sendText(scopedId(pageId, riya.waId), 'Hi')).rejects.toMatchObject({
      error: { code: 551, retry: 'no' },
    });
  });

  it('M1-26: a Page token checks valid, Disconnect unsubscribes the Page, and a revoked token fails with 190', async () => {
    const { pageId, pageToken } = await connectPage();
    const health = await debugToken(graph, {
      appId: APP_ID,
      appSecret: APP_SECRET,
      token: pageToken,
    });
    expect(health).toMatchObject({ isValid: true, expiresAt: null });
    expect(tokenProblem('messenger', health)).toBeNull();
    expect(tokenProblem('instagram', health)).toBeNull();

    const sender = new MetaMessagingSender(graph, {
      channel: 'messenger',
      pageId,
      accessToken: pageToken,
    });
    expect((await revoke({ channel: 'messenger', assetId: pageId })).status).toBe(200);
    await expect(sender.sendText(scopedId(pageId, riya.waId), 'Hi')).rejects.toMatchObject({
      error: { code: 190, channelState: 'needs_attention' },
    });
    const after = await debugToken(graph, {
      appId: APP_ID,
      appSecret: APP_SECRET,
      token: pageToken,
    });
    expect(tokenProblem('messenger', after)).toBe('token_invalid');

    // A fresh login (Reconnect) works again, and can unsubscribe the Page.
    const fresh = await connectPage();
    await unsubscribePage(graph, fresh.pageToken, fresh.pageId);
    expect(sandbox.state.page(pageId)!.subscribedFields).toEqual([]);
    await expect(
      sandbox.sendMessagingInbound({
        channel: 'messenger',
        assetId: pageId,
        customer: riya,
        kind: 'text',
      }),
    ).rejects.toMatchObject({ status: 422 });
  });
});

describe('Meta sandbox: channel health (M1-26)', () => {
  it('debug_token answers for the app token only, and a revoked business token fails sends and checks', async () => {
    const { phoneNumberId, wabaId, accessToken } = await connect();
    await subscribeApp(graph, accessToken, wabaId);
    const health = await debugToken(graph, {
      appId: APP_ID,
      appSecret: APP_SECRET,
      token: accessToken,
    });
    expect(health).toEqual({
      isValid: true,
      expiresAt: null,
      scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'],
    });
    expect(tokenProblem('whatsapp', health)).toBeNull();
    await expect(
      debugToken(graph, { appId: APP_ID, appSecret: 'wrong', token: accessToken }),
    ).rejects.toMatchObject({ code: 190 });

    expect(await (await revoke({ phoneNumberId })).json()).toEqual({ revoked: 1 });
    const sender = new WhatsAppSender(graph, { phoneNumberId, accessToken });
    await expect(sender.sendText('919876543210', 'Hello')).rejects.toMatchObject({
      error: { code: 190, channelState: 'needs_attention' },
    });
    const after = await debugToken(graph, {
      appId: APP_ID,
      appSecret: APP_SECRET,
      token: accessToken,
    });
    expect(after.isValid).toBe(false);
    expect(tokenProblem('whatsapp', after)).toBe('token_invalid');
    // The revoked token cannot unsubscribe either (the app's Disconnect logs it and carries on).
    await expect(unsubscribeApp(graph, accessToken, wabaId)).rejects.toMatchObject({ code: 190 });
  });

  it('Disconnect with a working token unsubscribes the WABA', async () => {
    const { phoneNumberId, wabaId, accessToken } = await connect();
    await subscribeApp(graph, accessToken, wabaId);
    await unsubscribeApp(graph, accessToken, wabaId);
    expect(sandbox.state.phone(phoneNumberId)).toMatchObject({ subscribed: false });
  });

  it('refuses a revoke for an unknown account', async () => {
    expect((await revoke({ channel: 'messenger', assetId: '1' })).status).toBe(422);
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
