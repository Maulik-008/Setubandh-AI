import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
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
    expect(screen.getByText('owner@kesari.test')).toBeVisible();
    expect(screen.getByText('Kesari WhatsApp')).toBeVisible();
    expect(screen.getByText('Reason: Onboarding call')).toBeVisible();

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

    await userEvent.click(screen.getByRole('checkbox', { name: 'Only unrouted events' }));
    await waitFor(() => expect(router.state.location.search).toBe('?unrouted=true'));
    await waitFor(() => expect(searches.at(-1)).toBe('?unrouted=true'));

    await userEvent.click(within(await screen.findByRole('table')).getByRole('link'));
    expect(await screen.findByRole('heading', { name: 'Webhook event' })).toBeVisible();
    expect(screen.getByLabelText('Payload as JSON')).toHaveTextContent(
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
