import { startFakeGraph, type FakeGraph } from '@setubandh/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  debugToken,
  GraphClient,
  MetaApiError,
  sendFailureReason,
  tokenProblem,
  unsubscribeApp,
  unsubscribePage,
} from '../src/index';

// M1-26: token checks and webhook unsubscribes over the Graph client, against a fake Graph API.

describe('channel health (M1-26)', () => {
  let fake: FakeGraph;
  let graph: GraphClient;
  beforeAll(async () => {
    fake = await startFakeGraph();
    graph = new GraphClient({ baseUrl: fake.url, version: 'v24.0' });
  });
  afterAll(() => fake.close());
  beforeEach(() => fake.reset());

  const app = { appId: '1234567890', appSecret: 'app-secret' };

  it('debugToken asks with the app token and reads validity, expiry and scopes', async () => {
    fake.on('GET', 'debug_token', {
      body: {
        data: { is_valid: true, expires_at: 1_800_000_000, scopes: ['pages_messaging', 'x'] },
      },
    });
    const health = await debugToken(graph, { ...app, token: 'EAAG-page-token' });
    expect(health).toEqual({
      isValid: true,
      expiresAt: new Date(1_800_000_000 * 1000),
      scopes: ['pages_messaging', 'x'],
    });
    const call = fake.calls[0]!;
    expect(call.query).toMatchObject({
      input_token: 'EAAG-page-token',
      access_token: '1234567890|app-secret',
    });
  });

  it('a token that never expires has no expiry; an invalid one is reported', async () => {
    fake.on('GET', 'debug_token', { body: { data: { is_valid: true, expires_at: 0 } } });
    expect((await debugToken(graph, { ...app, token: 't' })).expiresAt).toBeNull();
    fake.reset();
    fake.on('GET', 'debug_token', { body: { data: { is_valid: false, scopes: [] } } });
    expect(await debugToken(graph, { ...app, token: 't' })).toEqual({
      isValid: false,
      expiresAt: null,
      scopes: [],
    });
  });

  it('tokenProblem: invalid, missing the channel permission, or fine', () => {
    const ok = { isValid: true, expiresAt: null, scopes: ['instagram_manage_messages'] };
    expect(tokenProblem('instagram', ok)).toBeNull();
    expect(tokenProblem('messenger', ok)).toBe('permission_missing');
    expect(tokenProblem('whatsapp', { ...ok, scopes: [] })).toBeNull();
    expect(tokenProblem('whatsapp', { ...ok, isValid: false })).toBe('token_invalid');
  });

  it('sendFailureReason names the reason for each code that needs attention', () => {
    expect(sendFailureReason(190)).toBe('token_invalid');
    expect(sendFailureReason(200)).toBe('permission_missing');
    expect(sendFailureReason(230)).toBe('permission_missing');
    expect(sendFailureReason(131031)).toBe('account_restricted');
  });

  it('unsubscribes a WABA and a Page with DELETE and the channel token', async () => {
    fake.on('DELETE', '102290129340398/subscribed_apps', { body: { success: true } });
    fake.on('DELETE', '106540352242901/subscribed_apps', { body: { success: true } });
    await unsubscribeApp(graph, 'EAAG-business', '102290129340398');
    await unsubscribePage(graph, 'EAAG-page', '106540352242901');
    expect(fake.calls.map((c) => [c.method, c.path, c.headers.authorization])).toEqual([
      ['DELETE', '102290129340398/subscribed_apps', 'Bearer EAAG-business'],
      ['DELETE', '106540352242901/subscribed_apps', 'Bearer EAAG-page'],
    ]);
  });

  it('a refused unsubscribe surfaces as a Meta error', async () => {
    fake.on('DELETE', /subscribed_apps$/, {
      status: 400,
      body: { error: { message: 'Invalid OAuth access token', code: 190 } },
    });
    await expect(unsubscribePage(graph, 'bad', '1')).rejects.toBeInstanceOf(MetaApiError);
  });
});
