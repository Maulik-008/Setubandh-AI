import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { FacebookLoginResponse } from '../../channels/facebookSdk';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  findVisibleText,
  mockSession,
  mockWorkspaces,
  renderApp,
  sessionBody,
} from '../../test/render';

// M1-16: Settings › Channels with a stubbed Facebook SDK (real Chromium, MSW-mocked API).

const CHANNEL = {
  id: '01900000-0000-7000-8000-0000000000e1',
  type: 'whatsapp',
  name: 'Kesari Threads',
  status: 'connected',
  displayNumber: '+91 98123 45678',
  verifiedName: 'Kesari Threads',
  quality: 'GREEN',
  tier: 'TIER_1K',
  connectedAt: '2026-12-15T09:00:00.000Z',
};
const CONFIG = {
  appId: '1234567890',
  configId: '987654321',
  graphVersion: 'v24.0',
  sdkUrl: 'https://connect.facebook.net/en_US/sdk.js',
};

/** A stand-in for the Facebook JS SDK: records calls and lets the test finish or cancel. */
function stubFacebookSdk() {
  const stub = {
    inits: [] as unknown[],
    logins: [] as Record<string, unknown>[],
    callback: null as ((response: FacebookLoginResponse) => void) | null,
    init(params: unknown) {
      stub.inits.push(params);
    },
    login(callback: (response: FacebookLoginResponse) => void, options: Record<string, unknown>) {
      stub.logins.push(options);
      stub.callback = callback;
    },
  };
  window.FB = stub;
  return stub;
}

/** What Meta's popup posts to the page while Embedded Signup runs. */
function postSessionInfo(event: string, data: object, origin = 'https://www.facebook.com') {
  window.dispatchEvent(
    new MessageEvent('message', {
      origin,
      data: JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data }),
    }),
  );
}

function mockChannelsApi(options: { channels?: object[]; connect?: 'ok' | 'fail' } = {}) {
  const calls = { connects: [] as unknown[], configs: 0 };
  let list = options.channels ?? [];
  worker.use(
    http.get('/v1/channels', () => HttpResponse.json({ channels: list })),
    http.get('/v1/channels/whatsapp/config', () => {
      calls.configs++;
      return HttpResponse.json(CONFIG);
    }),
    http.post('/v1/channels/whatsapp/embedded-signup', async ({ request }) => {
      calls.connects.push(await request.json());
      if (options.connect === 'fail') {
        return apiError(
          502,
          'CHANNEL_CONNECT_FAILED',
          'This number already has a two-step verification PIN. Turn it off in WhatsApp Manager, then connect again. Nothing was saved.',
        );
      }
      list = [CHANNEL];
      return HttpResponse.json(CHANNEL, { status: 201 });
    }),
  );
  return calls;
}

const connectButton = () => findVisibleByRole('button', 'Connect WhatsApp');
// Astryx buttons stay focusable when disabled: they use aria-disabled, not the native attribute.
const expectDisabled = (button: HTMLElement) =>
  expect(button).toHaveAttribute('aria-disabled', 'true');
const expectEnabled = (button: HTMLElement) =>
  expect(button).not.toHaveAttribute('aria-disabled', 'true');

describe('Settings › Channels: connect WhatsApp (M1-16)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
  });
  afterEach(() => {
    delete window.FB;
  });

  it('explains the requirements, then connects through the popup and shows the number', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockChannelsApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');

    expect(await findVisibleText('Before you connect')).toBeVisible();
    expect(await findVisibleText(/not active in the regular WhatsApp/)).toBeVisible();
    const button = await connectButton();
    await waitFor(() => expectEnabled(button));
    expect(fb.inits).toEqual([
      { appId: CONFIG.appId, autoLogAppEvents: true, xfbml: false, version: 'v24.0' },
    ]);

    await userEvent.click(button);
    expect(fb.logins).toHaveLength(1);
    expect(fb.logins[0]).toMatchObject({
      config_id: CONFIG.configId,
      response_type: 'code',
      override_default_response_type: true,
    });
    expect(await findVisibleText('Finish the steps in the Facebook window.')).toBeVisible();

    postSessionInfo('FINISH', { phone_number_id: '106540352242922', waba_id: '102290129340398' });
    fb.callback!({ status: 'connected', authResponse: { code: 'code-from-popup' } });

    await waitFor(() =>
      expect(calls.connects).toEqual([
        { code: 'code-from-popup', wabaId: '102290129340398', phoneNumberId: '106540352242922' },
      ]),
    );
    expect(
      await findVisibleText('Kesari Threads is connected. New messages will appear in the inbox.'),
    ).toBeVisible();
    expect(await findVisibleText('+91 98123 45678')).toBeVisible();
    expect(await findVisibleText('High')).toBeVisible();
    expect(await findVisibleText('1,000 customers a day')).toBeVisible();
    expect(await findVisibleText('Add a payment method in WhatsApp Manager.')).toBeVisible();
    const manager = await findVisibleByRole('link', /Open WhatsApp Manager/);
    expect(manager).toHaveAttribute('href', 'https://business.facebook.com/wa/manage/home/');
    expect(manager).toHaveAttribute('target', '_blank');
    // The limit is now reached: the button stays, disabled, with the reason.
    await waitFor(async () => expectDisabled(await connectButton()));
    expect(await findVisibleText(/allows 1 WhatsApp number per workspace/)).toBeVisible();
    // And the sidebar lists the channel.
    expect(await findVisibleByRole('link', 'Kesari Threads')).toBeVisible();
  });

  it('AC: cancelling the popup sends nothing and says nothing changed', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockChannelsApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await connectButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    fb.callback!({ status: 'unknown', authResponse: null });
    expect(await findVisibleText('Connection cancelled. Nothing was changed.')).toBeVisible();
    expect(calls.connects).toEqual([]);
  });

  it('ignores session info from any origin but Facebook', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockChannelsApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await connectButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    postSessionInfo('FINISH', { phone_number_id: '1', waba_id: '2' }, 'https://evil.example');
    postSessionInfo('CANCEL', { current_step: 'PHONE_NUMBER_SETUP' });
    fb.callback!({ authResponse: null });
    expect(await findVisibleText('Connection cancelled. Nothing was changed.')).toBeVisible();
    expect(calls.connects).toEqual([]);
  });

  it("shows the API's plain-language reason when Meta refuses, and nothing is listed", async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockChannelsApi({ connect: 'fail' });
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await connectButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    postSessionInfo('FINISH', { phone_number_id: '106540352242922', waba_id: '102290129340398' });
    fb.callback!({ authResponse: { code: 'code' } });
    expect(await findVisibleText(/two-step verification PIN/)).toBeVisible();
    expect(calls.connects).toHaveLength(1);
    expect(screen.queryByText('Add a payment method in WhatsApp Manager.')).toBeNull();
  });

  describe('disabled states, each with the reason', () => {
    it('an Agent cannot connect, and the SDK and config are never loaded', async () => {
      mockSession(true);
      mockWorkspaces({ roleInA: 'agent' });
      const calls = mockChannelsApi();
      const fb = stubFacebookSdk();
      renderApp('/settings/channels');
      expectDisabled(await connectButton());
      expect(
        await findVisibleText('Only the Owner or an Admin can connect channels.'),
      ).toBeVisible();
      expect(screen.queryByText('Before you connect')).toBeNull();
      expect(calls.configs).toBe(0);
      expect(fb.inits).toEqual([]);
    });

    it('an unverified email is asked to confirm first', async () => {
      mockSession(sessionBody({ emailVerified: false }));
      mockWorkspaces();
      const calls = mockChannelsApi();
      renderApp('/settings/channels');
      expectDisabled(await connectButton());
      expect(await findVisibleText(/Confirm your email first/)).toBeVisible();
      expect(calls.configs).toBe(0);
    });

    it('the beta limit is explained when a number is already connected', async () => {
      mockSession(true);
      mockWorkspaces();
      mockChannelsApi({ channels: [CHANNEL] });
      renderApp('/settings/channels');
      expect(await findVisibleText('+91 98123 45678')).toBeVisible();
      expectDisabled(await connectButton());
      expect(await findVisibleText(/allows 1 WhatsApp number per workspace/)).toBeVisible();
    });
  });

  it('offers a retry when the channels cannot be loaded', async () => {
    mockSession(true);
    mockWorkspaces();
    worker.use(http.get('/v1/channels', () => apiError(500, 'INTERNAL', 'Something went wrong.')));
    renderApp('/settings/channels');
    expect(await findVisibleText('Channels could not be loaded.')).toBeVisible();
    expect(await findVisibleByRole('button', 'Try again')).toBeVisible();
  });
});
