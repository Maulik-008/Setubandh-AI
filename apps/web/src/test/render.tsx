import { render } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AppProviders, createQueryClient } from '../app/AppProviders';
import { routes } from '../app/router';
import { session } from '../api/client';
import { RealtimeConnectContext } from '../realtime/connect';
import { worker } from './msw';
import { FakeRealtimeSocket } from './realtime';

export const USER = {
  id: '01900000-0000-7000-8000-000000000001',
  email: 'asha@example.com',
  name: 'Asha',
  emailVerified: true,
};

export const sessionBody = (overrides: Partial<typeof USER> = {}, accessToken = 'access-1') => ({
  accessToken,
  expiresIn: 900,
  user: { ...USER, ...overrides },
});

/** The API's error shape (requirements §12.1). */
export const apiError = (
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) => HttpResponse.json({ error: { code, message, details, requestId: 'req-test' } }, { status });

/** Start signed out (the refresh cookie is missing) or signed in (refresh succeeds). */
export function mockSession(signedIn: boolean | ReturnType<typeof sessionBody>) {
  worker.use(
    http.post('/v1/auth/refresh', () =>
      signedIn
        ? HttpResponse.json(signedIn === true ? sessionBody() : signedIn)
        : apiError(401, 'SESSION_REVOKED', 'Your session has ended.'),
    ),
    // Signup is open unless a test says otherwise (M1-31).
    http.get('/v1/auth/signup-config', () => HttpResponse.json({ mode: 'open' })),
    // The legal pages' operator details (M1-32).
    http.get('/v1/legal', () =>
      HttpResponse.json({
        version: '2026-12-21',
        entity: 'Setubandh AI (test)',
        email: 'privacy@example.test',
        grievanceOfficer: 'Grievance Officer, privacy@example.test',
      }),
    ),
  );
}

/**
 * Render the real app routes at `path`, with fresh providers. The realtime socket is a fake
 * (`realtime`), so no test opens a network connection.
 */
export function renderApp(path: string) {
  session.setAccessToken(null);
  session.setWorkspace(null);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const realtime = new FakeRealtimeSocket();
  const queryClient = createQueryClient();
  const view = render(
    <RealtimeConnectContext value={() => realtime.asSocket()}>
      <AppProviders queryClient={queryClient}>
        <RouterProvider router={router} />
      </AppProviders>
    </RealtimeConnectContext>,
  );
  return { ...view, router, realtime, queryClient };
}

/**
 * Wait for `text` to be visible on the page. Astryx keeps an off-screen announcer region with
 * copies of status messages, so "the first match" can be a hidden copy.
 */
export async function findVisibleText(text: string | RegExp): Promise<HTMLElement> {
  const { screen, waitFor } = await import('@testing-library/react');
  let found: HTMLElement | undefined;
  await waitFor(
    () => {
      found = screen
        .getAllByText(text)
        .find((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
      if (!found) throw new Error(`No visible element with text ${String(text)}`);
    },
    { timeout: 5000 },
  );
  return found!;
}

/** The form-level error (FormError), not the field messages or the announcer region. */
export async function findFormError(text: string | RegExp): Promise<HTMLElement> {
  const el = await findVisibleText(text);
  const alert = el.closest('[data-form-error]');
  if (!alert) throw new Error(`"${String(text)}" is not inside the form error`);
  return alert as HTMLElement;
}

export const WS_A = '01900000-0000-7000-8000-0000000000a1';
export const WS_B = '01900000-0000-7000-8000-0000000000b2';
/** My membership in each workspace. */
export const ME_A = '01900000-0000-7000-8000-00000000e0a1';
export const ME_B = '01900000-0000-7000-8000-00000000e0b2';

export const OWNER_PERMISSIONS = [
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
] as const;
export const AGENT_PERMISSIONS = [
  'inbox.view_unassigned',
  'inbox.reply',
  'inbox.resolve',
  'inbox.assign_self',
  'contacts.edit',
  'saved_replies.manage_own',
] as const;

/** The owner's default notification matrix (M1-29); tests copy and change it. */
export const ownerPreferences = (
  publicKey: string | null = null,
): {
  preferences: { event: string; channels: Record<string, boolean> }[];
  push: { publicKey: string | null };
} => ({
  preferences: [
    { event: 'new_conversation', channels: { inApp: true, sound: true, push: false } },
    { event: 'assigned_message', channels: { inApp: true, sound: true, push: false } },
    { event: 'assigned', channels: { inApp: true, push: false } },
    { event: 'mention', channels: { inApp: true, push: false } },
    { event: 'channel_needs_attention', channels: { inApp: true, push: false, email: true } },
  ],
  push: { publicKey },
});

export interface WorkspaceMockLog {
  /** X-Workspace-Id of every GET /v1/workspace. */
  workspaceHeaders: (string | null)[];
  lastWorkspacePuts: unknown[];
}

/** Two workspaces: Owner of "Kesari Threads" (A, last used), Agent of "Second Shop" (B). */
export function mockWorkspaces(
  options: { roleInA?: 'owner' | 'admin' | 'agent' } = {},
): WorkspaceMockLog {
  const log: WorkspaceMockLog = { workspaceHeaders: [], lastWorkspacePuts: [] };
  const roleA = options.roleInA ?? 'owner';
  worker.use(
    http.get('/v1/workspaces', () =>
      HttpResponse.json({
        workspaces: [
          { id: WS_A, name: 'Kesari Threads', role: roleA },
          { id: WS_B, name: 'Second Shop', role: 'agent' },
        ],
        lastWorkspaceId: WS_A,
      }),
    ),
    // Beta limits (M1-31) with only the owner; limit tests override this.
    http.get('/v1/workspace/limits', () =>
      HttpResponse.json({
        limits: { members: 5, whatsapp: 1, messenger: 2, instagram: 2, historyMonths: 12 },
        usage: { members: 1, whatsapp: 0, messenger: 0, instagram: 0 },
      }),
    ),
    // No channels yet (the sidebar asks on every screen); channel tests override this.
    http.get('/v1/channels', () => HttpResponse.json({ channels: [] })),
    // Home (M1-28) before any rollup; Home tests override this.
    http.get('/v1/home/summary', () =>
      HttpResponse.json({ metrics: null, waiting: { total: 0, items: [] }, checklist: null }),
    ),
    // Notifications (M1-29): nothing yet, defaults for an owner; notification tests override.
    http.get('/v1/notifications', () =>
      HttpResponse.json({ items: [], unreadCount: 0, nextCursor: null }),
    ),
    http.get('/v1/me/notification-preferences', () => HttpResponse.json(ownerPreferences())),
    http.put('/v1/me/last-workspace', async ({ request }) => {
      log.lastWorkspacePuts.push(await request.json());
      return new HttpResponse(null, { status: 204 });
    }),
    http.get('/v1/workspace', ({ request }) => {
      const ws = request.headers.get('x-workspace-id');
      log.workspaceHeaders.push(ws);
      const isA = ws === WS_A;
      const role = isA ? roleA : 'agent';
      return HttpResponse.json({
        id: ws,
        name: isA ? 'Kesari Threads' : 'Second Shop',
        timezone: 'Asia/Kolkata',
        country: 'IN',
        currency: 'INR',
        agentsSeeAllConversations: false,
        assignOnReply: true,
        status: 'active',
        membershipId: isA ? ME_A : ME_B,
        role,
        permissions: role === 'agent' ? AGENT_PERMISSIONS : OWNER_PERMISSIONS,
        availability: 'offline',
      });
    }),
  );
  return log;
}

/**
 * The visible element with this role and name. AppShell keeps a hidden copy of the side nav for
 * the mobile drawer, and Astryx announcers copy messages, so "the first match" can be hidden.
 */
export async function findVisibleByRole(role: string, name: string | RegExp): Promise<HTMLElement> {
  const { screen, waitFor } = await import('@testing-library/react');
  let found: HTMLElement | undefined;
  await waitFor(
    () => {
      found = screen
        .getAllByRole(role, { name })
        .find((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
      if (!found) throw new Error(`No visible ${role} named ${String(name)}`);
    },
    { timeout: 5000 },
  );
  return found!;
}
