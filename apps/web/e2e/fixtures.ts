import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

export const COLOR_SCHEMES = ['light', 'dark'] as const;

export const WS_A = '01900000-0000-7000-8000-0000000000a1';
export const WS_B = '01900000-0000-7000-8000-0000000000b2';
/** My membership: the first member in the members list. */
export const ME_A = '01900000-0000-7000-8000-0000000000c1';
export const ME_B = '01900000-0000-7000-8000-00000000e0b2';
export const ME = {
  id: '01900000-0000-7000-8000-000000000001',
  email: 'asha@example.com',
  name: 'Asha Mehta',
  emailVerified: true,
};

const OWNER_PERMISSIONS = [
  'inbox.view_all',
  'inbox.view_unassigned',
  'inbox.reply',
  'inbox.resolve',
  'inbox.assign_self',
  'inbox.assign_any',
  'contacts.edit',
  'saved_replies.manage_own',
  'saved_replies.manage_shared',
  'channels.manage',
  'members.manage',
  'workspace.settings',
  'workspace.transfer_ownership',
];

/**
 * A signed-in session against a mocked API: two workspaces (Owner of A, Agent of B), members and
 * an invitation in A. Requests that are not mocked get a 404 in the API's error shape.
 */
const INBOX_CHANNEL = {
  id: '01900000-0000-7000-8000-0000000000e1',
  type: 'whatsapp',
  name: 'Kesari Threads',
};
const INBOX_ROWS = [
  { name: 'Meera Iyer', preview: 'Is the silk dupatta in stock?', unread: 2, assignee: null },
  { name: 'Arjun Shah', preview: 'Thanks, received it today', unread: 0, assignee: 'Ravi Kumar' },
  { name: 'Fatima Khan', preview: null, unread: 0, assignee: null },
].map((r, n) => ({
  id: `01900000-0000-7000-8000-00000000c00${n}`,
  status: 'open',
  channel: INBOX_CHANNEL,
  contact: { id: `01900000-0000-7000-8000-00000000d00${n}`, name: r.name, phone: '+919812345678' },
  assignee: r.assignee
    ? { membershipId: '01900000-0000-7000-8000-0000000000f1', name: r.assignee }
    : null,
  lastMessagePreview: r.preview,
  unreadCount: r.unread,
}));

/** M1-22: the closed-window picker: one with variables, one plain, one it cannot send. */
export const TEMPLATES = [
  {
    id: '01900000-0000-7000-8000-0000000007a1',
    name: 'order_update',
    language: 'en',
    category: 'UTILITY',
    status: 'APPROVED',
    text: 'Hi {{1}}, your order {{2}} is on its way.',
    placeholders: [
      { part: 'body', key: '1' },
      { part: 'body', key: '2' },
    ],
    components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' }],
    unsendableReason: null,
  },
  {
    id: '01900000-0000-7000-8000-0000000007a2',
    name: 'hello_world',
    language: 'en_US',
    category: 'UTILITY',
    status: 'APPROVED',
    text: 'Hello! Thanks for reaching out. How can we help?',
    placeholders: [],
    components: [{ type: 'BODY', text: 'Hello! Thanks for reaching out. How can we help?' }],
    unsendableReason: null,
  },
  {
    id: '01900000-0000-7000-8000-0000000007a3',
    name: 'new_arrivals',
    language: 'en',
    category: 'MARKETING',
    status: 'APPROVED',
    text: 'New arrivals are in!',
    placeholders: [],
    components: [
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'New arrivals are in!' },
    ],
    unsendableReason:
      'This template needs a file, code or link for each send, so it cannot be sent from the inbox yet.',
  },
];

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const INBOX_THREAD = [
  {
    direction: 'in',
    senderType: 'contact',
    sender: null,
    status: null,
    error: null,
    content: { type: 'text', text: 'Is the silk dupatta in stock?' },
  },
  {
    direction: 'out',
    senderType: 'agent',
    status: 'read',
    error: null,
    sender: { membershipId: '01900000-0000-7000-8000-0000000000f1', name: 'Ravi Kumar' },
    content: { type: 'text', text: 'Yes, maroon is in stock.' },
  },
  {
    direction: 'out',
    senderType: 'ai',
    sender: null,
    status: 'delivered',
    error: null,
    content: { type: 'text', text: 'It ships in 2 days.' },
  },
  {
    direction: 'out',
    senderType: 'agent',
    status: 'failed',
    sender: { membershipId: '01900000-0000-7000-8000-0000000000f1', name: 'Ravi Kumar' },
    error: { code: '131047', text: 'More than 24 hours have passed since the customer replied.' },
    content: { type: 'text', text: 'A code for you: FESTIVE10' },
  },
].map((m, n) => ({
  ...m,
  id: `01900000-0000-7000-8000-00000000e10${n}`,
  sentAt: at(30 - n),
  attachment: null,
}));

const INBOX_NOTES = [
  {
    id: '01900000-0000-7000-8000-00000000e200',
    conversationId: '01900000-0000-7000-8000-00000000c000',
    author: { membershipId: '01900000-0000-7000-8000-0000000000f1', name: 'Ravi Kumar' },
    body: 'Checking the godown, @Asha Agent please confirm the colour.',
    mentions: [{ membershipId: '01900000-0000-7000-8000-0000000000f2', name: 'Asha Agent' }],
    createdAt: at(29.5),
  },
];

const SAVED_REPLIES = [
  {
    id: '01900000-0000-7000-8000-00000000e300',
    shortcut: 'pickup',
    body: 'Our courier picks it up tomorrow, {{contact.first_name}}.',
    scope: 'personal',
    canEdit: true,
    updatedAt: at(60),
  },
  {
    id: '01900000-0000-7000-8000-00000000e301',
    shortcut: 'thanks',
    body: 'Hi {{contact.first_name}}, thank you for shopping with us! {{agent.name}}',
    scope: 'shared',
    canEdit: true,
    updatedAt: at(90),
  },
];

/** Public endpoints: the signup mode (M1-31), the legal details and a data deletion status (M1-32). */
export async function mockPublicApi(page: Page) {
  const json = (body: unknown, status = 200) => ({ status, json: body });
  await page.route('**/v1/auth/signup-config', (route) => route.fulfill(json({ mode: 'open' })));
  await page.route('**/v1/legal', (route) =>
    route.fulfill(
      json({
        version: '2026-12-21',
        entity: 'Setubandh AI (test)',
        email: 'privacy@example.test',
        grievanceOfficer: 'Grievance Officer, privacy@example.test',
      }),
    ),
  );
  await page.route('**/v1/data-deletion/*', (route) =>
    route.fulfill(
      json({
        confirmationCode: 'K7M2Q9XR4TBA',
        status: 'pending',
        requestedAt: '2026-12-20T10:00:00.000Z',
        completedAt: null,
      }),
    ),
  );
}

export async function mockSignedInApi(
  page: Page,
  options: { emailVerified?: boolean; channels?: object[]; home?: object } = {},
) {
  const user = { ...ME, emailVerified: options.emailVerified ?? true };
  const json = (body: unknown, status = 200) => ({ status, json: body });
  await page.route('**/v1/**', (route) =>
    route.fulfill(
      json({ error: { code: 'NOT_FOUND', message: 'Not mocked.', requestId: 'e2e' } }, 404),
    ),
  );
  // M1-16: channels, the Embedded Signup config, and a stand-in for the Facebook JS SDK, so no
  // test ever loads Meta's real script.
  await page.route('**/v1/channels', (route) =>
    route.fulfill(json({ channels: options.channels ?? [] })),
  );
  // One channel's health, read when its details open (M1-26).
  await page.route('**/v1/channels/*/health', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const channel = (options.channels as { id: string }[] | undefined)?.find((c) => c.id === id);
    return route.fulfill({
      status: channel ? 200 : 404,
      contentType: 'application/json',
      body: JSON.stringify(channel ?? { error: { code: 'NOT_FOUND', message: 'Not found.' } }),
    });
  });
  await page.route('**/v1/channels/whatsapp/config', (route) =>
    route.fulfill(
      json({
        appId: '1234567890',
        configId: '987654321',
        graphVersion: 'v24.0',
        sdkUrl: 'https://connect.facebook.net/en_US/sdk.js',
      }),
    ),
  );
  // M1-24: the Facebook Login config for Pages and Instagram.
  await page.route('**/v1/channels/facebook/config', (route) =>
    route.fulfill(
      json({
        appId: '1234567890',
        configId: '555000111',
        graphVersion: 'v24.0',
        sdkUrl: 'https://connect.facebook.net/en_US/sdk.js',
      }),
    ),
  );
  // M1-19: no API server behind the preview, so the realtime socket is closed at once.
  await page.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  // M1-20: a few conversations, so the inbox sweep checks real rows.
  const conversations = INBOX_ROWS.map((row, n) => ({
    ...row,
    lastActivityAt: new Date(Date.now() - n * 3_600_000).toISOString(),
    // M1-22: open, closing soon (amber), and closed ("Window closed" in the list).
    windowExpiresAt: new Date(Date.now() + [20, 1, -3][n]! * 3_600_000).toISOString(),
  }));
  await page.route('**/v1/conversations?*', (route) =>
    route.fulfill(json({ data: conversations, nextCursor: null })),
  );
  await page.route('**/v1/conversations/counts*', (route) =>
    route.fulfill(json({ all: 3, mine: 1, unassigned: 1, resolved: 12 })),
  );
  // M1-21: the first conversation's thread, with an agent reply, an AI reply and a failed send.
  // Later routes win in Playwright, so let /counts fall through to its own handler above.
  await page.route('**/v1/conversations/*', (route) =>
    new URL(route.request().url()).pathname.endsWith('/counts')
      ? route.fallback()
      : route.fulfill(json(conversations[0])),
  );
  await page.route('**/v1/conversations/*/messages*', (route) =>
    route.fulfill(json({ data: INBOX_THREAD.toReversed(), nextCursor: null })),
  );
  await page.route('**/v1/conversations/*/templates', (route) =>
    route.fulfill(json({ data: TEMPLATES })),
  );
  await page.route('**/v1/canned-responses', (route) =>
    route.fulfill(json({ data: SAVED_REPLIES })),
  );
  await page.route('**/v1/conversations/*/notes', (route) =>
    route.fulfill(json({ data: INBOX_NOTES })),
  );
  await page.route('**/v1/conversations/*/read', (route) => route.fulfill({ status: 204 }));
  // M1-28: Home before any rollup, unless a test passes a summary.
  await page.route('**/v1/home/summary', (route) =>
    route.fulfill(
      json(options.home ?? { metrics: null, waiting: { total: 0, items: [] }, checklist: null }),
    ),
  );
  // M1-29: three notifications (two unread) and the owner's default switches.
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const conv = conversations[0]!.id;
  await page.route('**/v1/notifications', (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: '01900000-0000-7000-8000-00000000f001',
            type: 'assigned',
            data: { conversationId: conv, actorName: 'Rohan Gupta', contactName: 'Meera Iyer' },
            readAt: null,
            createdAt: minutesAgo(4),
          },
          {
            id: '01900000-0000-7000-8000-00000000f002',
            type: 'new_conversation',
            data: { conversationId: conv, contactName: 'Arjun Mehta', channelType: 'instagram' },
            readAt: null,
            createdAt: minutesAgo(50),
          },
          {
            id: '01900000-0000-7000-8000-00000000f003',
            type: 'channel_needs_attention',
            data: { channelName: 'Kesari Threads' },
            readAt: minutesAgo(600),
            createdAt: minutesAgo(1500),
          },
        ],
        unreadCount: 2,
        nextCursor: null,
      }),
    ),
  );
  await page.route('**/v1/me/notification-preferences', (route) =>
    route.fulfill(
      json({
        preferences: [
          { event: 'new_conversation', channels: { inApp: true, sound: true, push: false } },
          { event: 'assigned_message', channels: { inApp: true, sound: false, push: true } },
          { event: 'assigned', channels: { inApp: true, push: true } },
          { event: 'mention', channels: { inApp: false, push: true } },
          { event: 'channel_needs_attention', channels: { inApp: true, push: false, email: true } },
        ],
        push: { publicKey: null },
      }),
    ),
  );
  // M1-27: the contact panel of the first conversation.
  await page.route('**/v1/contacts/*', (route) =>
    route.fulfill(
      json({
        id: conversations[0]!.contact.id,
        name: conversations[0]!.contact.name,
        phone: '+919812345678',
        tags: ['VIP', 'Bridal'],
        firstSeenAt: at(60 * 24 * 40),
        identities: [
          { channelType: 'whatsapp', channelName: 'Kesari Threads', value: '+919812345678' },
          { channelType: 'instagram', channelName: '@kesari.threads', value: '@meera.styles' },
          { channelType: 'messenger', channelName: 'Kesari Page', value: null },
        ],
        conversations: [
          {
            id: conversations[0]!.id,
            status: 'open',
            channel: { id: conversations[0]!.channel.id, type: 'whatsapp', name: 'Kesari Threads' },
            lastActivityAt: at(26),
            lastMessagePreview: 'Is the silk dupatta in stock?',
          },
          {
            id: '01900000-0000-7000-8000-00000000c0ff',
            status: 'resolved',
            channel: {
              id: '01900000-0000-7000-8000-00000000e0ff',
              type: 'instagram',
              name: '@kesari.threads',
            },
            lastActivityAt: at(60 * 24 * 40),
            lastMessagePreview: 'Loved the lehenga',
          },
        ],
      }),
    ),
  );
  await page.route('https://connect.facebook.net/**', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'window.FB = { init() {}, login(cb) { cb({ authResponse: null }); } }; window.fbAsyncInit && window.fbAsyncInit();',
    }),
  );
  await page.route('**/v1/auth/refresh', (route) =>
    route.fulfill(json({ accessToken: 'e2e-access', expiresIn: 900, user })),
  );
  await page.route('**/v1/me/last-workspace', (route) => route.fulfill({ status: 204 }));
  await page.route('**/v1/workspaces', (route) =>
    route.fulfill(
      json({
        workspaces: [
          { id: WS_A, name: 'Kesari Threads', role: 'owner' },
          { id: WS_B, name: 'Second Shop', role: 'agent' },
        ],
        lastWorkspaceId: WS_A,
      }),
    ),
  );
  await page.route('**/v1/me', (route) =>
    route.fulfill(json({ ...user, locale: 'en', avatarUrl: null, twoFactorEnabled: false })),
  );
  await page.route('**/v1/members', (route) =>
    route.fulfill(
      json({
        members: [
          {
            id: '01900000-0000-7000-8000-0000000000c1',
            userId: ME.id,
            name: ME.name,
            email: ME.email,
            role: 'owner',
            joinedAt: '2026-11-02T09:00:00.000Z',
            availability: 'online',
          },
          {
            id: '01900000-0000-7000-8000-0000000000c2',
            userId: '01900000-0000-7000-8000-000000000002',
            name: 'Ravi Kumar',
            email: 'ravi@example.com',
            role: 'admin',
            joinedAt: '2026-11-10T09:00:00.000Z',
            availability: 'online',
          },
          {
            id: '01900000-0000-7000-8000-0000000000c3',
            userId: '01900000-0000-7000-8000-000000000003',
            name: 'Neha Shah',
            email: 'neha@example.com',
            role: 'agent',
            joinedAt: '2026-11-18T09:00:00.000Z',
            availability: 'online',
          },
        ],
      }),
    ),
  );
  await page.route('**/v1/invitations', (route) =>
    route.fulfill(
      json({
        invitations: [
          {
            id: '01900000-0000-7000-8000-0000000000d1',
            email: 'arjun@example.com',
            role: 'agent',
            expiresAt: '2026-12-01T09:00:00.000Z',
            createdAt: '2026-11-24T09:00:00.000Z',
          },
        ],
      }),
    ),
  );
  await page.route('**/v1/workspace/limits', (route) =>
    route.fulfill(
      json({
        limits: { members: 5, whatsapp: 1, messenger: 2, instagram: 2, historyMonths: 12 },
        usage: { members: 4, whatsapp: 0, messenger: 0, instagram: 0 },
      }),
    ),
  );
  await mockPublicApi(page);
  await page.route('**/v1/workspace', (route) => {
    const ws = route.request().headers()['x-workspace-id'];
    const isA = ws === WS_A;
    return route.fulfill(
      json({
        id: ws,
        name: isA ? 'Kesari Threads' : 'Second Shop',
        timezone: 'Asia/Kolkata',
        country: 'IN',
        currency: 'INR',
        agentsSeeAllConversations: false,
        assignOnReply: true,
        status: 'active',
        membershipId: isA ? ME_A : ME_B,
        role: isA ? 'owner' : 'agent',
        permissions: isA
          ? OWNER_PERMISSIONS
          : [
              'inbox.view_unassigned',
              'inbox.reply',
              'inbox.resolve',
              'inbox.assign_self',
              'contacts.edit',
              'saved_replies.manage_own',
            ],
        availability: 'online',
      }),
    );
  });
}

interface Fixtures {
  /** Run axe on the current page and fail on any serious or critical violation (requirements §16). */
  expectAccessible: (options?: { include?: string; exclude?: string[] }) => Promise<void>;
  /** Mock the API so pages render deterministically without a backend (signed out by default). */
  mockApi: (page?: Page) => Promise<void>;
  /** What the browser computes for a CSS colour (e.g. `hsl(222 20% 12%)`), to compare with computed styles. */
  computedColor: (css: string) => Promise<string>;
}

/**
 * Shared E2E fixtures. Signed-in tests (from M1-09 on) will add a `storageState`
 * fixture here that logs in once per worker and reuses the session.
 */
export const test = base.extend<Fixtures>({
  // M1-33: every page runs under the shipped Content-Security-Policy (vite preview sends it); a
  // violation fails the test that caused it.
  context: async ({ context }, use) => {
    const violations: string[] = [];
    await context.exposeBinding('__reportCspViolation', (_source, violation: string) => {
      violations.push(violation);
    });
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        // WebKit reports the <style> Playwright injects to freeze animations for screenshots, with
        // no source file. Styles the app's code or HTML adds always carry their URL.
        if (event.effectiveDirective === 'style-src-elem' && !event.sourceFile) return;
        const report = (window as unknown as { __reportCspViolation: (v: string) => void })
          .__reportCspViolation;
        report(
          `${event.effectiveDirective} blocked ${event.blockedURI || 'inline'} at ${event.sourceFile}:${event.lineNumber}`,
        );
      });
    });
    await use(context);
    expect(violations, 'Content-Security-Policy violations').toEqual([]);
  },
  expectAccessible: async ({ page }, use) => {
    await use(async ({ include, exclude = [] } = {}) => {
      let builder = new AxeBuilder({ page }).withTags([
        'wcag2a',
        'wcag2aa',
        'wcag21a',
        'wcag21aa',
        'wcag22aa',
      ]);
      if (include) builder = builder.include(include);
      for (const selector of exclude) builder = builder.exclude(selector);
      const { violations } = await builder.analyze();
      const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(
        blocking.map(
          (v) =>
            `${v.impact}: ${v.id} (${v.nodes.length} nodes: ${v.nodes
              .slice(0, 3)
              .map((n) => n.target.join(' '))
              .join(' | ')}) ${v.helpUrl}`,
        ),
        'serious or critical accessibility violations',
      ).toEqual([]);
    });
  },
  mockApi: async ({ page }, use) => {
    await use(async (target = page) => {
      await mockPublicApi(target);
      await target.route('**/v1/auth/refresh', (route) =>
        route.fulfill({
          status: 401,
          json: {
            error: {
              code: 'SESSION_REVOKED',
              message: 'Your session has ended.',
              requestId: 'e2e',
            },
          },
        }),
      );
    });
  },
  computedColor: async ({ page }, use) => {
    await use((css) =>
      page.evaluate((value) => {
        const probe = document.createElement('span');
        probe.style.color = value;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }, css),
    );
  },
});

export { expect };
