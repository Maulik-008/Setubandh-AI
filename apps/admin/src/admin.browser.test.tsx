import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { AdminInviteCode } from '@setubandh/shared';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  adminSession,
  AUDIT_ENTRY,
  CHANNEL_HEALTH,
  EVENT_ID,
  TENANT_ID,
  TENANT_ROWS,
  tenantDetail,
  WEBHOOK,
} from './test/fixtures';
import { worker } from './test/msw';
import { apiError, mockSession, renderApp } from './test/render';

// M1-30 admin web: sign-in, tenants, suspend with a reason, webhooks and replay, channel health,
// audit, and every list's loading, empty and error states.

const list = <T,>(items: T[]) => HttpResponse.json({ items, nextCursor: null });

describe('admin sign-in (M1-30)', () => {
  it('signed out: a screen sends you to sign-in, which needs the code and returns you there', async () => {
    mockSession(null);
    const logins: unknown[] = [];
    worker.use(
      http.post('/admin/auth/login', async ({ request }) => {
        logins.push(await request.json());
        return HttpResponse.json(adminSession());
      }),
      http.get('/admin/tenants', () => list(TENANT_ROWS)),
    );
    const router = renderApp('/tenants?status=active');
    expect(await screen.findByRole('heading', { name: 'Admin sign-in' })).toBeVisible();
    expect(router.state.location.search).toContain('next=');

    await userEvent.fill(screen.getByRole('textbox', { name: /Email/ }), 'ops@setubandh.test');
    await userEvent.fill(screen.getByLabelText(/^Password/), 'admin correct horse');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    // Checked on submit, not by disabling the button.
    expect(await screen.findByText('Enter the 6-digit code from your app.')).toBeVisible();
    expect(logins).toHaveLength(0);

    await userEvent.fill(screen.getByRole('textbox', { name: /6-digit code/ }), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Tenants', level: 1 })).toBeVisible();
    expect(logins).toEqual([
      { email: 'ops@setubandh.test', password: 'admin correct horse', code: '123456' },
    ]);
    expect(router.state.location.pathname).toBe('/tenants');
    expect(router.state.location.search).toBe('?status=active');
    // Let the list finish loading, so no request outlives the test.
    expect(await screen.findByRole('table')).toBeVisible();
  });

  it("shows the API's message on a failed sign-in and clears the used code", async () => {
    mockSession(null);
    worker.use(
      http.post('/admin/auth/login', () =>
        apiError(401, 'ADMIN_LOGIN_FAILED', 'The email, password or code is not right.'),
      ),
    );
    renderApp('/login');
    await userEvent.fill(await screen.findByRole('textbox', { name: /Email/ }), 'ops@x.test');
    await userEvent.fill(screen.getByLabelText(/^Password/), 'wrong password');
    await userEvent.fill(screen.getByRole('textbox', { name: /6-digit code/ }), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('The email, password or code is not right.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /6-digit code/ })).toHaveValue('');
  });
});

describe('tenants (M1-30)', () => {
  it('lists tenants with their counts and searches through the URL', async () => {
    mockSession('super_admin');
    const searches: string[] = [];
    worker.use(
      http.get('/admin/tenants', ({ request }) => {
        const url = new URL(request.url);
        searches.push(url.search);
        return list(url.searchParams.get('q') ? [TENANT_ROWS[1]!] : TENANT_ROWS);
      }),
    );
    const router = renderApp('/tenants');
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('row', { name: /Kesari Threads/ });
    expect(within(row).getByText('owner@kesari.test')).toBeVisible();
    expect(within(row).getByText('1,280')).toBeVisible();
    expect(within(row).getByText('Active')).toBeVisible();
    expect(within(table).getByRole('link', { name: 'Kesari Threads' })).toHaveAttribute(
      'href',
      `/tenants/${TENANT_ID}`,
    );

    await userEvent.fill(
      screen.getByRole('searchbox', { name: /Name, slug or owner email/ }),
      'indigo',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(router.state.location.search).toBe('?q=indigo'));
    // Indigo was in the first page too: wait for the new list (no Kesari), then read it.
    await waitFor(() => expect(screen.queryByText('Kesari Threads')).toBeNull());
    expect(await screen.findByText('Indigo Home')).toBeVisible();
    expect(searches.at(-1)).toBe('?q=indigo');
  });

  it('designs the empty and error states, with retry', async () => {
    mockSession('super_admin');
    let fail = true;
    worker.use(
      http.get('/admin/tenants', () =>
        fail ? apiError(500, 'INTERNAL', 'Something went wrong on our side.') : list([]),
      ),
    );
    renderApp('/tenants');
    expect(await screen.findByText('Something went wrong on our side.')).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'No tenants yet' })).toBeVisible();
  });

  it('AC: suspending needs a reason, then shows the suspended state', async () => {
    mockSession('super_admin');
    const calls: { url: string; body: unknown }[] = [];
    let current = tenantDetail();
    worker.use(
      http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(current)),
      http.post(`/admin/tenants/${TENANT_ID}/suspend`, async ({ request }) => {
        calls.push({ url: request.url, body: await request.json() });
        current = tenantDetail({ status: 'suspended' });
        return HttpResponse.json(current);
      }),
      http.get('/admin/tenants', () => list(TENANT_ROWS)),
      http.get('/admin/audit-logs', () => list([AUDIT_ENTRY])),
    );
    renderApp(`/tenants/${TENANT_ID}`);
    expect(await screen.findByRole('heading', { name: 'Kesari Threads', level: 1 })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    const dialog = await screen.findByRole('dialog', { name: 'Suspend Kesari Threads?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(await within(dialog).findByText('Say why, in a few words.')).toBeVisible();
    expect(calls).toHaveLength(0);

    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Chargeback');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toEqual({ reason: 'Chargeback' });
    expect(
      await screen.findByText(/Suspended: members can sign in and messages still arrive/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Unsuspend' })).toBeVisible();
  });

  it('splits a tenant into tabs, each with its own URL (redesign phase 7)', async () => {
    mockSession('super_admin');
    worker.use(http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail())));
    const router = renderApp(`/tenants/${TENANT_ID}`);
    // The name sits in the top bar with the slug, outside the page's content.
    const title = await screen.findByRole('heading', { name: 'Kesari Threads', level: 1 });
    expect(title.closest('main')).toBeNull();
    expect(screen.getByRole('region', { name: 'Profile' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Limits' })).toBeVisible();
    expect(screen.queryByText('owner@kesari.test')).toBeNull();

    await userEvent.click(screen.getByRole('link', { name: /^Members \d/ }));
    expect(await screen.findByText('owner@kesari.test')).toBeVisible();
    expect(router.state.location.pathname).toBe(`/tenants/${TENANT_ID}/members`);
    expect(screen.queryByRole('region', { name: 'Profile' })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: /^Channels \d/ }));
    expect(await screen.findByText('Kesari WhatsApp')).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Activity' }));
    expect(await screen.findByText('Reason: Onboarding call')).toBeVisible();
    // An unknown tab goes back to the first one.
    await act(() => router.navigate(`/tenants/${TENANT_ID}/nope`));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/tenants/${TENANT_ID}`));
  });

  it('keeps the title through the phone menu, and cuts a long one short', async () => {
    mockSession('super_admin');
    const name = 'Kesari Threads and Handloom Sarees of Maheshwar and Chanderi Private Limited';
    worker.use(
      http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail({ name }))),
    );
    await page.viewport(1024, 800);
    renderApp(`/tenants/${TENANT_ID}`);
    const title = await screen.findByRole('heading', { name, level: 1 });
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    // One row: the sign-out button sits beside the title, not under it.
    expect(signOut.getBoundingClientRect().top).toBeLessThan(title.getBoundingClientRect().bottom);

    await page.viewport(390, 800);
    await userEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { name, level: 1 })).toBeVisible();
    await page.viewport(1280, 800);
  });

  it("shows the API's message when the change fails, and keeps the dialog open", async () => {
    mockSession('super_admin');
    worker.use(
      http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail())),
      http.post(`/admin/tenants/${TENANT_ID}/suspend`, () =>
        apiError(409, 'CONFLICT', 'This workspace is already suspended.'),
      ),
    );
    renderApp(`/tenants/${TENANT_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Chargeback');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This workspace is already suspended.',
    );
  });

  it('saves the internal note with a reason', async () => {
    mockSession('support');
    const bodies: unknown[] = [];
    worker.use(
      http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail())),
      http.put(`/admin/tenants/${TENANT_ID}/note`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(tenantDetail({ internalNote: 'Call before changes' }));
      }),
      http.get('/admin/tenants', () => list(TENANT_ROWS)),
      http.get('/admin/audit-logs', () => list([AUDIT_ENTRY])),
    );
    renderApp(`/tenants/${TENANT_ID}`);
    // Support may write notes but not suspend.
    await userEvent.click(await screen.findByRole('button', { name: 'Edit note' }));
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Internal note' });
    await userEvent.fill(
      within(dialog).getByRole('textbox', { name: 'Note' }),
      'Call before changes',
    );
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Pilot call');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save note' }));
    await waitFor(() =>
      expect(bodies).toEqual([{ note: 'Call before changes', reason: 'Pilot call' }]),
    );
    const profile = screen.getByRole('region', { name: 'Profile' });
    expect(await within(profile).findByText('Call before changes')).toBeVisible();
  });
});

describe('webhooks (M1-30)', () => {
  it('lists events, filters unrouted, opens the payload and replays it with a reason', async () => {
    mockSession('super_admin');
    const searches: string[] = [];
    const replays: unknown[] = [];
    worker.use(
      http.get('/admin/webhook-events', ({ request }) => {
        searches.push(new URL(request.url).search);
        const { payload: _payload, ...row } = WEBHOOK;
        return list([row]);
      }),
      http.get(`/admin/webhook-events/${EVENT_ID}`, () => HttpResponse.json(WEBHOOK)),
      http.post('/admin/webhook-events/replay', async ({ request }) => {
        replays.push(await request.json());
        return HttpResponse.json({ queued: 1 }, { status: 202 });
      }),
      http.get('/admin/audit-logs', () => list([])),
    );
    const router = renderApp('/webhooks');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Phone 109876543210')).toBeVisible();
    expect(within(table).getByText('Unrouted')).toBeVisible();

    await userEvent.click(screen.getByRole('radio', { name: 'Only unrouted' }));
    await waitFor(() => expect(router.state.location.search).toBe('?unrouted=true'));
    await waitFor(() => expect(searches.at(-1)).toBe('?unrouted=true'));

    await userEvent.click(within(await screen.findByRole('table')).getByRole('link'));
    expect(await screen.findByRole('heading', { name: 'Webhook event' })).toBeVisible();
    expect(await screen.findByLabelText('Payload as JSON')).toHaveTextContent(
      '"object": "whatsapp_business_account"',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Replay' }));
    const dialog = await screen.findByRole('dialog', { name: 'Replay this event?' });
    await userEvent.fill(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Channel now connected',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replay' }));
    await waitFor(() =>
      expect(replays).toEqual([{ ids: [EVENT_ID], reason: 'Channel now connected' }]),
    );
  });

  it('checks the asset id on submit and shows the filtered empty state', async () => {
    mockSession('support');
    worker.use(http.get('/admin/webhook-events', () => list([])));
    renderApp('/webhooks');
    expect(await screen.findByRole('heading', { name: 'No webhook events yet' })).toBeVisible();
    // Support can look but not replay.
    expect(screen.queryByRole('button', { name: /Replay/ })).toBeNull();
    await userEvent.fill(screen.getByRole('textbox', { name: /Meta asset id/ }), 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByText(/Asset ids are digits only/)).toBeVisible();
    await userEvent.fill(screen.getByRole('textbox', { name: /Meta asset id/ }), '12345');
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByRole('heading', { name: 'No events match' })).toBeVisible();
  });
});

describe('channel health and audit (M1-30)', () => {
  it('lists channels needing attention with their issues in words', async () => {
    mockSession('support');
    worker.use(http.get('/admin/channels/health', () => HttpResponse.json(CHANNEL_HEALTH)));
    renderApp('/channels');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Kesari Threads' })).toBeVisible();
    expect(within(table).getByText('Needs attention')).toBeVisible();
    expect(within(table).getByText('Token expires within 7 days')).toBeVisible();
    expect(within(table).getByText('Low WhatsApp quality')).toBeVisible();
    // The channel type keeps its brand spelling.
    expect(within(table).getByText('WhatsApp', { exact: true })).toBeVisible();
  });

  it('says so when every channel is healthy', async () => {
    mockSession('support');
    worker.use(http.get('/admin/channels/health', () => HttpResponse.json({ items: [] })));
    renderApp('/channels');
    expect(await screen.findByRole('heading', { name: 'Every channel is healthy' })).toBeVisible();
  });

  it('lists audit entries with what changed and why, and filters by action', async () => {
    await page.viewport(1280, 800);
    mockSession('finance');
    const searches: string[] = [];
    worker.use(
      http.get('/admin/audit-logs', ({ request }) => {
        searches.push(new URL(request.url).search);
        return list([AUDIT_ENTRY]);
      }),
    );
    renderApp('/audit');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('note: none → Pilot customer')).toBeVisible();
    expect(within(table).getByText('Reason: Onboarding call')).toBeVisible();
    // Finance sees tenants and the audit log only.
    const nav = screen.getByRole('navigation', { name: 'Side navigation' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Tenants', 'Audit log']);
    expect(searches[0]).toBe('');
  });
});

describe('limits and signup (M1-31)', () => {
  const INVITE: AdminInviteCode = {
    id: '01936f9e-0000-7000-8000-0000000000c1',
    hint: 'WXYZ',
    label: 'Kesari pilot',
    maxUses: 3,
    usedCount: 1,
    expiresAt: null,
    revokedAt: null,
    state: 'active',
    createdAt: '2026-12-18T12:00:00.000Z',
  };

  it('shows plan, override and the value that applies, and edits limits with a reason', async () => {
    mockSession('super_admin');
    const bodies: Record<string, unknown>[] = [];
    worker.use(
      http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail())),
      http.post(`/admin/tenants/${TENANT_ID}/limits`, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        const base = tenantDetail();
        return HttpResponse.json(
          tenantDetail({
            limits: base.limits.map((l) =>
              l.key === 'members'
                ? {
                    ...l,
                    override: { value: 8, reason: 'Bigger team', expiresAt: null },
                    effective: 8,
                  }
                : l.key === 'whatsapp'
                  ? { ...l, override: null, effective: 1 }
                  : l,
            ),
          }),
        );
      }),
      http.get('/admin/tenants', () => list(TENANT_ROWS)),
      http.get('/admin/audit-logs', () => list([AUDIT_ENTRY])),
    );
    renderApp(`/tenants/${TENANT_ID}`);
    const section = await screen.findByRole('region', { name: 'Limits' });
    const whatsapp = within(section).getByRole('row', { name: /WhatsApp numbers/ });
    expect(whatsapp).toHaveTextContent('Two stores');
    expect(whatsapp).toHaveTextContent('Ends 1 Mar 2027');

    await userEvent.click(within(section).getByRole('button', { name: 'Edit limits' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit limits' });
    const members = within(dialog).getByRole('textbox', { name: /^Members/ });
    await userEvent.fill(members, 'lots');
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Bigger team');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save limits' }));
    expect(
      await within(dialog).findByText('Enter a whole number, or leave it empty to use the plan.'),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);

    // Members gets an override; clearing WhatsApp sends null so it goes back to the plan.
    await userEvent.fill(members, '8');
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /^WhatsApp numbers/ }), '');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save limits' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      limits: { members: 8, whatsapp: null },
      expiresAt: null,
      reason: 'Bigger team',
    });
    await waitFor(() =>
      expect(within(section).getByRole('row', { name: /^Members/ })).toHaveTextContent(
        'Bigger team',
      ),
    );
  });

  it('roles without the limits permission see the limits but cannot edit them', async () => {
    mockSession('support');
    worker.use(http.get(`/admin/tenants/${TENANT_ID}`, () => HttpResponse.json(tenantDetail())));
    renderApp(`/tenants/${TENANT_ID}`);
    const section = await screen.findByRole('region', { name: 'Limits' });
    expect(within(section).getByRole('row', { name: /Instagram accounts/ })).toBeVisible();
    expect(within(section).queryByRole('button', { name: 'Edit limits' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Signup' })).toBeNull();
  });

  it('switches the signup mode with a reason', async () => {
    mockSession('super_admin');
    const bodies: unknown[] = [];
    let mode = 'invite_code';
    worker.use(
      http.get('/admin/signup', () => HttpResponse.json({ mode, updatedAt: null })),
      http.put('/admin/signup', async ({ request }) => {
        const body = (await request.json()) as { mode: string };
        bodies.push(body);
        mode = body.mode;
        return HttpResponse.json({ mode, updatedAt: '2026-12-20T10:00:00.000Z' });
      }),
      http.get('/admin/invite-codes', () => list([INVITE])),
      http.get('/admin/audit-logs', () => list([])),
    );
    renderApp('/signup');
    const section = await screen.findByRole('region', { name: 'Signup mode' });
    expect(await within(section).findByText(/needs an invite code/)).toBeVisible();
    await userEvent.click(within(section).getByRole('button', { name: 'Change mode' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change signup mode' });
    expect(within(dialog).getByRole('radio', { name: /Open/ })).toBeChecked();
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Public launch');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save mode' }));
    await waitFor(() => expect(bodies).toEqual([{ mode: 'open', reason: 'Public launch' }]));
    expect(await within(section).findByText(/Anyone with the link/)).toBeVisible();
  });

  it('creates an invite code, shows it once with copy, and revokes a code with a reason', async () => {
    mockSession('super_admin');
    const created: unknown[] = [];
    const revoked: unknown[] = [];
    let items = [INVITE];
    worker.use(
      http.get('/admin/signup', () => HttpResponse.json({ mode: 'invite_code', updatedAt: null })),
      http.get('/admin/invite-codes', () => list(items)),
      http.post('/admin/invite-codes', async ({ request }) => {
        const body = (await request.json()) as { label: string; maxUses: number };
        created.push(body);
        const inviteCode = {
          ...INVITE,
          id: '01936f9e-0000-7000-8000-0000000000c2',
          hint: 'K7PQ',
          label: body.label,
          maxUses: body.maxUses,
          usedCount: 0,
        };
        items = [inviteCode, ...items];
        return HttpResponse.json({ inviteCode, code: 'ABCD-EFGH-K7PQ' }, { status: 201 });
      }),
      http.post(`/admin/invite-codes/${INVITE.id}/revoke`, async ({ request }) => {
        revoked.push(await request.json());
        items = items.map((c) =>
          c.id === INVITE.id
            ? { ...c, state: 'revoked' as const, revokedAt: '2026-12-20T10:00:00.000Z' }
            : c,
        );
        return HttpResponse.json(items.find((c) => c.id === INVITE.id));
      }),
      http.get('/admin/audit-logs', () => list([])),
    );
    renderApp('/signup');
    const section = await screen.findByRole('region', { name: 'Invite codes' });
    expect(await within(section).findByText('Kesari pilot')).toBeVisible();
    expect(within(section).getByText('1 of 3')).toBeVisible();

    await userEvent.click(within(section).getByRole('button', { name: 'Create code' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create invite code' });
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /^Uses/ }), '0');
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Pilot');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create code' }));
    // Field errors fade in; wait for them rather than read mid-animation.
    await waitFor(() => expect(within(dialog).getByText('Say who the code is for.')).toBeVisible());
    await waitFor(() => expect(within(dialog).getByText('Allow at least 1 use.')).toBeVisible());
    expect(created).toHaveLength(0);

    await userEvent.fill(within(dialog).getByRole('textbox', { name: /^For/ }), 'Lotus Spa');
    await userEvent.fill(within(dialog).getByRole('textbox', { name: /^Uses/ }), '2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create code' }));
    await waitFor(() =>
      expect(created).toEqual([
        { label: 'Lotus Spa', maxUses: 2, expiresAt: null, reason: 'Pilot' },
      ]),
    );
    const shown = await screen.findByRole('dialog', { name: 'Invite code created' });
    await waitFor(() => expect(within(shown).getByText('ABCD-EFGH-K7PQ')).toBeVisible());
    expect(within(shown).getByText(/not shown again/)).toBeVisible();
    await userEvent.click(within(shown).getByRole('button', { name: 'Copy code' }));
    expect(await within(shown).findByRole('button', { name: 'Copied' })).toBeVisible();
    await userEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    expect(await within(section).findByText('Lotus Spa')).toBeVisible();
    // The list shows only the last four characters afterwards.
    expect(screen.queryByText('ABCD-EFGH-K7PQ')).toBeNull();

    await userEvent.click(
      within(section).getByRole('button', { name: 'Revoke the code for Kesari pilot' }),
    );
    const revoke = await screen.findByRole('dialog', { name: 'Revoke the code for Kesari pilot?' });
    await userEvent.fill(within(revoke).getByRole('textbox', { name: /Reason/ }), 'Shared online');
    await userEvent.click(within(revoke).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revoked).toEqual([{ reason: 'Shared online' }]));
    expect(await within(section).findByText('Revoked')).toBeVisible();
  });

  it('designs the empty invite code list', async () => {
    mockSession('super_admin');
    worker.use(
      http.get('/admin/signup', () => HttpResponse.json({ mode: 'open', updatedAt: null })),
      http.get('/admin/invite-codes', () => list([])),
    );
    renderApp('/signup');
    expect(await screen.findByRole('heading', { name: 'No invite codes yet' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Signup' })).toBeVisible();
  });
});
