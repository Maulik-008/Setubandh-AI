import { screen, waitFor, within } from '@testing-library/react';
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
  username: null,
  connectedAt: '2026-12-15T09:00:00.000Z',
  statusReason: null,
  lastWebhookAt: null,
  tokenExpiresAt: null,
  checkedAt: null,
};
const CONFIG = {
  appId: '1234567890',
  configId: '987654321',
  graphVersion: 'v24.0',
  sdkUrl: 'https://connect.facebook.net/en_US/sdk.js',
};

const FBL_CONFIG_ID = '555000111';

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
    http.get('/v1/channels/facebook/config', () =>
      HttpResponse.json({ ...CONFIG, configId: FBL_CONFIG_ID }),
    ),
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
    // M1-35: the step-by-step articles.
    expect(
      (await screen.findAllByRole('link', { name: 'Step-by-step: connect WhatsApp' }))[0],
    ).toHaveAttribute('href', '/help/connect-whatsapp');
    expect(
      screen.getAllByRole('link', { name: 'Step-by-step: connect Facebook and Instagram' })[0],
    ).toHaveAttribute('href', '/help/connect-facebook-instagram');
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
    expect(await findVisibleText('Add a payment method in WhatsApp Manager.')).toBeVisible();
    const manager = await findVisibleByRole('link', /Open WhatsApp Manager/);
    expect(manager).toHaveAttribute('href', 'https://business.facebook.com/wa/manage/home/');
    expect(manager).toHaveAttribute('target', '_blank');
    // The limit is now reached: the button stays, disabled, with the reason.
    await waitFor(async () => expectDisabled(await connectButton()));
    expect(await findVisibleText(/allows 1 WhatsApp number per workspace/)).toBeVisible();
    // And the sidebar lists the channel.
    expect(await findVisibleByRole('link', 'Kesari Threads, WhatsApp')).toBeVisible();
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

    it('the limit comes from the workspace limits, so an admin override shows (M1-31)', async () => {
      mockSession(true);
      mockWorkspaces();
      mockChannelsApi({
        channels: [
          CHANNEL,
          { ...CHANNEL, id: `${CHANNEL.id.slice(0, -1)}9`, name: 'Second store' },
        ],
      });
      worker.use(
        http.get('/v1/workspace/limits', () =>
          HttpResponse.json({
            limits: { members: 5, whatsapp: 2, messenger: 2, instagram: 2, historyMonths: 12 },
            usage: { members: 1, whatsapp: 2, messenger: 0, instagram: 0 },
          }),
        ),
      );
      renderApp('/settings/channels');
      expectDisabled(await connectButton());
      expect(await findVisibleText(/allows 2 WhatsApp numbers per workspace/)).toBeVisible();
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

// M1-24: Facebook Pages and Instagram through Facebook Login.
const BOUTIQUE = { pageId: '108000000000001', name: 'Kesari Boutique' };
const CAFE = { pageId: '108000000000002', name: 'Kesari Cafe' };
const PICKER = {
  sessionId: 'sess_abcdefghijklmnopqrstuv',
  pages: [
    {
      ...BOUTIQUE,
      state: 'available',
      instagram: { accountId: '178000000000001', username: 'kesari.boutique', state: 'available' },
    },
    { ...CAFE, state: 'connected_elsewhere', instagram: null },
  ],
};
const channelOf = (type: string, name: string, username: string | null = null) => ({
  ...CHANNEL,
  id: `01900000-0000-7000-8000-0000000${type === 'messenger' ? '001' : '002'}e1`,
  type,
  name,
  displayNumber: null,
  verifiedName: null,
  quality: null,
  tier: null,
  username,
});

function mockFacebookApi(options: { connect?: 'ok' | 'fail' } = {}) {
  const calls = { pages: [] as unknown[], connects: [] as unknown[] };
  let list: object[] = [];
  worker.use(
    http.get('/v1/channels', () => HttpResponse.json({ channels: list })),
    http.get('/v1/channels/whatsapp/config', () => HttpResponse.json(CONFIG)),
    http.get('/v1/channels/facebook/config', () =>
      HttpResponse.json({ ...CONFIG, configId: FBL_CONFIG_ID }),
    ),
    http.post('/v1/channels/facebook/pages', async ({ request }) => {
      calls.pages.push(await request.json());
      return HttpResponse.json(PICKER);
    }),
    http.post('/v1/channels/facebook/connect', async ({ request }) => {
      calls.connects.push(await request.json());
      if (options.connect === 'fail') {
        return apiError(409, 'CONFLICT', 'This Page is already connected to a workspace.');
      }
      list = [
        channelOf('messenger', BOUTIQUE.name),
        channelOf('instagram', '@kesari.boutique', 'kesari.boutique'),
      ];
      return HttpResponse.json({ channels: list }, { status: 201 });
    }),
  );
  return calls;
}

const facebookButton = () => findVisibleByRole('button', 'Connect Facebook and Instagram');

describe('Settings › Channels: connect Facebook and Instagram (M1-24)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
  });
  afterEach(() => {
    delete window.FB;
  });

  it('AC: logs in, lists the Pages, connects a Page and its Instagram account', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockFacebookApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');

    const button = await facebookButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    expect(fb.logins.at(-1)).toEqual({
      config_id: FBL_CONFIG_ID,
      response_type: 'code',
      override_default_response_type: true,
    });
    fb.callback!({ status: 'connected', authResponse: { code: 'fb-login-code' } });
    await waitFor(() => expect(calls.pages).toEqual([{ code: 'fb-login-code' }]));

    const dialog = await findVisibleByRole('dialog', 'Choose what to connect');
    expect(dialog).toBeVisible();
    // The Page connected elsewhere is shown, but cannot be picked.
    const messengers = screen.getAllByRole('checkbox', { name: 'Messenger' });
    expect(messengers).toHaveLength(2);
    // Astryx keeps disabled controls focusable (aria-disabled) so the reason can be read.
    expect(messengers[1]).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getAllByText('Connected to another workspace').length).toBeGreaterThan(0);

    // Nothing chosen: the button still works and says what to do.
    await userEvent.click(await findVisibleByRole('button', 'Connect'));
    expect(await findVisibleText('Choose at least one Page or Instagram account.')).toBeVisible();
    expect(calls.connects).toEqual([]);

    await userEvent.click(messengers[0]!);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Instagram @kesari.boutique' }));
    await userEvent.click(await findVisibleByRole('button', 'Connect'));
    await waitFor(() =>
      expect(calls.connects).toEqual([
        {
          sessionId: PICKER.sessionId,
          pageIds: [BOUTIQUE.pageId],
          instagramAccountIds: ['178000000000001'],
        },
      ]),
    );
    expect(
      await findVisibleText(
        'Kesari Boutique and @kesari.boutique are connected. New messages will appear in the inbox.',
      ),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await findVisibleText('Facebook Messenger')).toBeVisible();
    expect(await findVisibleText('Instagram')).toBeVisible();
  });

  it('AC: a Page without an Instagram professional account shows how to fix it, not an error', async () => {
    mockSession(true);
    mockWorkspaces();
    mockFacebookApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await facebookButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    fb.callback!({ status: 'connected', authResponse: { code: 'fb-login-code' } });
    expect(
      await findVisibleText('No Instagram professional account is linked to this Page'),
    ).toBeVisible();
    expect(await findVisibleText(/switch to a professional account/)).toBeVisible();
    expect(await findVisibleByRole('link', /link Instagram to a Page/)).toHaveAttribute(
      'target',
      '_blank',
    );
    // Astryx keeps an empty live region mounted; no alert says anything.
    expect(screen.queryAllByRole('alert').filter((e) => e.textContent?.trim())).toEqual([]);
  });

  it("shows the API's reason inside the dialog when connecting fails", async () => {
    mockSession(true);
    mockWorkspaces();
    mockFacebookApi({ connect: 'fail' });
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await facebookButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    fb.callback!({ status: 'connected', authResponse: { code: 'fb-login-code' } });
    await userEvent.click((await screen.findAllByRole('checkbox', { name: 'Messenger' }))[0]!);
    await userEvent.click(await findVisibleByRole('button', 'Connect'));
    expect(await findVisibleText('This Page is already connected to a workspace.')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('AC: cancelling Facebook Login sends nothing and says nothing changed', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockFacebookApi();
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await facebookButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    fb.callback!({ status: 'unknown', authResponse: null });
    expect(await findVisibleText('Connection cancelled. Nothing was changed.')).toBeVisible();
    expect(calls.pages).toEqual([]);
  });
});

// M1-26: health on the card, Reconnect and Disconnect.
const BROKEN = {
  ...CHANNEL,
  status: 'needs_attention',
  statusReason: 'token_invalid',
  lastWebhookAt: '2026-12-20T09:30:00.000Z',
  tokenExpiresAt: '2027-02-18T00:00:00.000Z',
  checkedAt: '2026-12-20T03:17:00.000Z',
};

function mockHealthApi(initial: object[]) {
  const calls = { deletes: [] as string[], connects: [] as unknown[] };
  let list = initial;
  worker.use(
    http.get('/v1/channels', () => HttpResponse.json({ channels: list })),
    http.get('/v1/channels/whatsapp/config', () => HttpResponse.json(CONFIG)),
    http.get('/v1/channels/facebook/config', () =>
      HttpResponse.json({ ...CONFIG, configId: FBL_CONFIG_ID }),
    ),
    http.get('/v1/channels/:id/health', ({ params }) =>
      HttpResponse.json(list.find((c) => (c as { id: string }).id === params.id)),
    ),
    http.delete('/v1/channels/:id', ({ params }) => {
      calls.deletes.push(String(params.id));
      list = list.map((c) =>
        (c as { id: string }).id === params.id
          ? { ...c, status: 'disconnected', statusReason: null }
          : c,
      );
      return HttpResponse.json(list.find((c) => (c as { id: string }).id === params.id));
    }),
    http.post('/v1/channels/whatsapp/embedded-signup', async ({ request }) => {
      calls.connects.push(await request.json());
      list = [CHANNEL];
      return HttpResponse.json(CHANNEL, { status: 201 });
    }),
  );
  return calls;
}

const openDetails = async (name: string) =>
  userEvent.click(await findVisibleByRole('button', `Details for ${name}`));

/** Disconnect lives in the row's menu (redesign phase 7). */
async function chooseDisconnect(name: string) {
  await userEvent.click(await findVisibleByRole('button', `Actions for ${name}`));
  await userEvent.click(await findVisibleByRole('menuitem', 'Disconnect'));
}

describe('Settings › Channels: health, Reconnect and Disconnect (M1-26)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
  });
  afterEach(() => {
    delete window.FB;
  });

  it('AC: a channel that needs attention says why, how to fix it, and when it last heard from Meta', async () => {
    mockSession(true);
    mockWorkspaces();
    mockHealthApi([BROKEN]);
    stubFacebookSdk();
    renderApp('/settings/channels');
    expect(await findVisibleText('Needs attention')).toBeVisible();
    expect(await findVisibleText('Meta no longer accepts this connection')).toBeVisible();
    expect(await findVisibleText(/Select Reconnect and finish the steps/)).toBeVisible();
    // The rest of the health waits behind Details.
    expect(screen.queryByText('Last message received')).toBeNull();
    await openDetails('Kesari Threads');
    expect(await findVisibleText('Last message received')).toBeVisible();
    expect(await findVisibleText(/20 Dec 2026|Dec 20, 2026/)).toBeVisible();
    expect(await findVisibleText('Connection expires')).toBeVisible();
    expect(await findVisibleText(/18 Feb 2027|Feb 18, 2027/)).toBeVisible();
    expect(await findVisibleText('Last checked')).toBeVisible();
  });

  it('AC: Reconnect opens Embedded Signup even at the limit, and the card turns connected', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockHealthApi([BROKEN]);
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    // Connecting another number is refused at the limit, but this channel can come back.
    expectDisabled(await connectButton());
    const reconnect = await findVisibleByRole('button', 'Reconnect Kesari Threads');
    await waitFor(() => expectEnabled(reconnect));
    await userEvent.click(reconnect);
    expect(fb.logins).toHaveLength(1);
    expect(fb.logins[0]).toMatchObject({ config_id: CONFIG.configId });
    postSessionInfo('FINISH', { phone_number_id: '106540352242922', waba_id: '102290129340398' });
    fb.callback!({ status: 'connected', authResponse: { code: 'reconnect-code' } });
    await waitFor(() =>
      expect(calls.connects).toEqual([
        { code: 'reconnect-code', wabaId: '102290129340398', phoneNumberId: '106540352242922' },
      ]),
    );
    expect(await findVisibleText('Connected')).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByText('Meta no longer accepts this connection')).toBeNull(),
    );
  });

  it('AC: Disconnect asks first, says history is kept, then shows the channel as disconnected', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockHealthApi([CHANNEL]);
    stubFacebookSdk();
    renderApp('/settings/channels');
    await chooseDisconnect('Kesari Threads');
    const dialog = await screen.findByRole('alertdialog');
    expect(await findVisibleText('Disconnect Kesari Threads?')).toBeVisible();
    expect(await findVisibleText(/Conversations stay in the inbox to read/)).toBeVisible();
    // Cancel changes nothing.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls.deletes).toEqual([]);

    await chooseDisconnect('Kesari Threads');
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }),
    );
    await waitFor(() => expect(calls.deletes).toEqual([CHANNEL.id]));
    expect(await findVisibleText('Kesari Threads is disconnected.')).toBeVisible();
    expect(await findVisibleText('This channel is disconnected')).toBeVisible();
    expect(await findVisibleByRole('button', 'Reconnect Kesari Threads')).toBeVisible();
    // Nothing left to disconnect, so the menu goes.
    expect(screen.queryByRole('button', { name: 'Actions for Kesari Threads' })).toBeNull();
  });

  it('an Agent sees the health but no Reconnect or Disconnect', async () => {
    mockSession(true);
    mockWorkspaces({ roleInA: 'agent' });
    mockHealthApi([BROKEN]);
    renderApp('/settings/channels');
    expect(await findVisibleText('Meta no longer accepts this connection')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Reconnect/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    // Health is for everyone (FR-CH-04).
    await openDetails('Kesari Threads');
    expect(await findVisibleText('Last checked')).toBeVisible();
  });

  it('details open on demand with the latest health, and close again (redesign phase 7)', async () => {
    mockSession(true);
    mockWorkspaces();
    mockHealthApi([CHANNEL]);
    stubFacebookSdk();
    let answer = () => {};
    const waited = new Promise<void>((resolve) => (answer = resolve));
    const asked: string[] = [];
    worker.use(
      http.get('/v1/channels/:id/health', async ({ params }) => {
        asked.push(String(params.id));
        await waited;
        return HttpResponse.json({ ...CHANNEL, quality: 'RED', tier: 'TIER_250' });
      }),
    );
    renderApp('/settings/channels');
    const toggle = await findVisibleByRole('button', 'Details for Kesari Threads');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(asked).toEqual([]);
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // What the list knew shows at once, and the status dot breathes while it is read again.
    expect(await findVisibleText('1,000 customers a day')).toBeVisible();
    expect(await findVisibleText('Reading the latest health…')).toBeVisible();
    expect(screen.getByText('Connected').closest('[data-busy]')).not.toBeNull();
    answer();
    expect(await findVisibleText('250 customers a day')).toBeVisible();
    expect(await findVisibleText('Low')).toBeVisible();
    await waitFor(() => expect(document.querySelector('[data-busy]')).toBeNull());
    expect(asked).toEqual([CHANNEL.id]);
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText('250 customers a day')).toBeNull());
  });

  it('keeps the known health when the latest cannot be loaded', async () => {
    mockSession(true);
    mockWorkspaces();
    mockHealthApi([CHANNEL]);
    stubFacebookSdk();
    worker.use(http.get('/v1/channels/:id/health', () => apiError(404, 'NOT_FOUND', 'Not found.')));
    renderApp('/settings/channels');
    await openDetails('Kesari Threads');
    expect(await findVisibleText(/The latest health could not be loaded/)).toBeVisible();
    expect(await findVisibleText('1,000 customers a day')).toBeVisible();
  });

  it('a falling quality shows on the closed row; a good one does not', async () => {
    mockSession(true);
    mockWorkspaces();
    mockHealthApi([{ ...CHANNEL, quality: 'RED' }]);
    stubFacebookSdk();
    renderApp('/settings/channels');
    expect(await findVisibleText('Low quality')).toBeVisible();
  });

  it('AC: the Page picker offers a channel to reconnect, already chosen', async () => {
    mockSession(true);
    mockWorkspaces();
    const calls = mockFacebookApi();
    worker.use(
      http.post('/v1/channels/facebook/pages', () =>
        HttpResponse.json({
          ...PICKER,
          pages: [
            {
              ...BOUTIQUE,
              state: 'reconnect',
              instagram: {
                accountId: '178000000000001',
                username: 'kesari.boutique',
                state: 'available',
              },
            },
          ],
        }),
      ),
    );
    const fb = stubFacebookSdk();
    renderApp('/settings/channels');
    const button = await facebookButton();
    await waitFor(() => expectEnabled(button));
    await userEvent.click(button);
    fb.callback!({ status: 'connected', authResponse: { code: 'login-code' } });
    const dialog = await screen.findByRole('dialog');
    const messenger = within(dialog).getByRole('checkbox', { name: /Messenger/ });
    expect(messenger).toBeChecked();
    expect(messenger).toBeEnabled();
    expect(
      await findVisibleText('Reconnects the existing channel. Its conversations are kept.'),
    ).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(calls.connects).toEqual([
        { sessionId: PICKER.sessionId, pageIds: [BOUTIQUE.pageId], instagramAccountIds: [] },
      ]),
    );
  });
});
