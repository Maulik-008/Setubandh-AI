import type { SavedReply } from '@setubandh/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import {
  apiError,
  findVisibleByRole,
  findVisibleText,
  mockSession,
  mockWorkspaces,
  renderApp,
  WS_A,
} from '../../test/render';

// M1-21 slice 4: Settings › Saved replies (FR-INBOX-47), real Chromium over MSW.

const id = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const reply = (n: number, over: Partial<SavedReply>): SavedReply => ({
  id: id(0x7000 + n),
  shortcut: `r${n}`,
  body: 'Text',
  scope: 'shared',
  canEdit: true,
  updatedAt: '2026-12-19T08:00:00.000Z',
  ...over,
});

interface Calls {
  creates: unknown[];
  patches: { id: string; body: unknown }[];
  deletes: string[];
}

/** An in-memory `/v1/canned-responses`; `conflict` makes POST answer 409 for that shortcut. */
function mockApi(start: SavedReply[], options: { conflict?: string; failList?: boolean } = {}) {
  const calls: Calls = { creates: [], patches: [], deletes: [] };
  let rows = [...start];
  worker.use(
    http.get('/v1/canned-responses', () =>
      options.failList
        ? apiError(500, 'INTERNAL', 'Something went wrong on our side.')
        : HttpResponse.json({ data: rows }),
    ),
    http.post('/v1/canned-responses', async ({ request }) => {
      const body = (await request.json()) as { shortcut: string; body: string; scope: 'shared' };
      calls.creates.push(body);
      if (body.shortcut === options.conflict) {
        const message = `There is already a saved reply with the shortcut /${body.shortcut}. Choose another shortcut.`;
        return HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message,
              details: { fields: { shortcut: message } },
              requestId: 'req-409',
            },
          },
          { status: 409 },
        );
      }
      const created = reply(rows.length + 50, { ...body, canEdit: true });
      rows = [...rows, created];
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('/v1/canned-responses/:id', async ({ params, request }) => {
      const body = (await request.json()) as Partial<SavedReply>;
      calls.patches.push({ id: String(params.id), body });
      rows = rows.map((r) => (r.id === params.id ? { ...r, ...body } : r));
      return HttpResponse.json(rows.find((r) => r.id === params.id));
    }),
    http.delete('/v1/canned-responses/:id', ({ params }) => {
      calls.deletes.push(String(params.id));
      rows = rows.filter((r) => r.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

const dialog = () => screen.findByRole('dialog');

describe('Settings › Saved replies (M1-21)', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    mockSession(true);
  });

  it('an empty list says what saved replies are for, with the one action to create one', async () => {
    mockWorkspaces();
    mockApi([]);
    renderApp('/settings/saved-replies');
    expect(
      await screen.findByRole('heading', { level: 3, name: 'No saved replies yet' }),
    ).toBeVisible();
    expect(await findVisibleByRole('button', 'New saved reply')).toBeVisible();
  });

  it('AC: lists shared and personal replies, with Edit and Delete only where allowed', async () => {
    mockWorkspaces({ roleInA: 'agent' });
    mockApi([
      reply(1, { shortcut: 'pickup', body: 'Courier tomorrow', scope: 'personal' }),
      reply(2, { shortcut: 'thanks', body: 'Thank you {{agent.name}}', canEdit: false }),
    ]);
    renderApp('/settings/saved-replies');
    const table = await screen.findByRole('table');
    const rows = await within(table).findAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('/pickup');
    expect(rows[1]).toHaveTextContent('Yours');
    expect(rows[2]).toHaveTextContent('/thanks');
    expect(rows[2]).toHaveTextContent('Shared');
    expect(within(rows[1]!).getByRole('button', { name: 'Edit' })).toBeVisible();
    expect(within(rows[2]!).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(rows[2]!).queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('AC: the Owner creates a shared reply; the shortcut is normalised before it is sent', async () => {
    mockWorkspaces();
    const calls = mockApi([]);
    renderApp('/settings/saved-replies');
    await userEvent.click(await findVisibleByRole('button', 'New saved reply'));
    const form = within(await dialog());
    await userEvent.fill(form.getByLabelText(/^Shortcut/), '/Thanks');
    await userEvent.fill(form.getByLabelText(/^Reply/), 'Hi {{contact.first_name}}!');
    expect(form.getAllByText('Everyone in the workspace')[0]).toBeVisible();
    await userEvent.click(form.getByRole('button', { name: 'Save reply' }));
    await waitFor(() =>
      expect(calls.creates).toEqual([
        { shortcut: 'thanks', body: 'Hi {{contact.first_name}}!', scope: 'shared' },
      ]),
    );
    expect(await findVisibleText('Saved /thanks')).toBeVisible();
    expect(await screen.findByRole('cell', { name: /\/thanks/ })).toBeVisible();
  });

  it('AC: an Agent can only create a personal reply (no scope choice)', async () => {
    mockWorkspaces({ roleInA: 'agent' });
    const calls = mockApi([]);
    renderApp('/settings/saved-replies');
    await userEvent.click(await findVisibleByRole('button', 'New saved reply'));
    const form = within(await dialog());
    expect(form.queryByText('Who can use it')).toBeNull();
    await userEvent.fill(form.getByLabelText(/^Shortcut/), 'pickup');
    await userEvent.fill(form.getByLabelText(/^Reply/), 'Courier tomorrow');
    await userEvent.click(form.getByRole('button', { name: 'Save reply' }));
    await waitFor(() =>
      expect(calls.creates).toEqual([
        { shortcut: 'pickup', body: 'Courier tomorrow', scope: 'personal' },
      ]),
    );
  });

  it('checks the form on submit: shortcut format and unknown variables, nothing sent', async () => {
    mockWorkspaces();
    const calls = mockApi([]);
    renderApp('/settings/saved-replies');
    await userEvent.click(await findVisibleByRole('button', 'New saved reply'));
    const form = within(await dialog());
    await userEvent.fill(form.getByLabelText(/^Shortcut/), 'two words');
    await userEvent.fill(form.getByLabelText(/^Reply/), 'Hi {{name}}');
    await userEvent.click(form.getByRole('button', { name: 'Save reply' }));
    expect(await form.findByText(/Use letters, numbers/)).toBeVisible();
    expect(form.getByText(/"\{\{name\}\}" is not a variable/)).toBeVisible();
    expect(calls.creates).toEqual([]);
  });

  it('a shortcut already taken shows the reason under the field, and the dialog stays open', async () => {
    mockWorkspaces();
    mockApi([reply(1, { shortcut: 'cod' })], { conflict: 'cod' });
    renderApp('/settings/saved-replies');
    await userEvent.click(await findVisibleByRole('button', 'New saved reply'));
    const form = within(await dialog());
    await userEvent.fill(form.getByLabelText(/^Shortcut/), 'cod');
    await userEvent.fill(form.getByLabelText(/^Reply/), 'Cash on delivery');
    await userEvent.click(form.getByRole('button', { name: 'Save reply' }));
    const reason =
      'There is already a saved reply with the shortcut /cod. Choose another shortcut.';
    // Under the field (Astryx field status), not as a banner above the form.
    const status = await waitFor(() => {
      const found = form
        .getAllByText(reason)
        .find((el) => el.closest('.astryx-field-status') ?? el.matches('.astryx-field-status'));
      expect(found).toBeTruthy();
      return found!;
    });
    await waitFor(() => expect(status).toBeVisible());
    expect(form.queryByRole('alert', { name: reason })).toBeNull();
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('edits a reply (shortcut and text, never the scope) and deletes one after confirming', async () => {
    mockWorkspaces();
    const target = reply(1, { shortcut: 'hours', body: 'Open 10 to 7' });
    const calls = mockApi([target]);
    renderApp('/settings/saved-replies');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = within(await dialog());
    expect(form.getByLabelText(/^Shortcut/)).toHaveValue('hours');
    expect(form.queryByText('Who can use it')).toBeNull();
    await userEvent.fill(form.getByLabelText(/^Reply/), 'Open 10 to 8');
    await userEvent.click(form.getByRole('button', { name: 'Save reply' }));
    await waitFor(() =>
      expect(calls.patches).toEqual([
        { id: target.id, body: { shortcut: 'hours', body: 'Open 10 to 8' } },
      ]),
    );
    expect(await screen.findByText('Open 10 to 8')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Delete /hours?');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete reply' }));
    await waitFor(() => expect(calls.deletes).toEqual([target.id]));
    expect(
      await screen.findByRole('heading', { level: 3, name: 'No saved replies yet' }),
    ).toBeVisible();
  });

  it('a list that fails to load offers a retry', async () => {
    mockWorkspaces();
    mockApi([], { failList: true });
    renderApp('/settings/saved-replies');
    expect(await findVisibleText('Something went wrong on our side.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  it('a Viewer reads the shared replies without any way to change them', async () => {
    mockWorkspaces();
    worker.use(
      http.get('/v1/workspace', () =>
        HttpResponse.json({
          id: WS_A,
          name: 'Kesari Threads',
          timezone: 'Asia/Kolkata',
          country: 'IN',
          currency: 'INR',
          agentsSeeAllConversations: false,
          assignOnReply: true,
          role: 'viewer',
          permissions: [],
          availability: 'offline',
        }),
      ),
    );
    mockApi([reply(1, { shortcut: 'thanks', canEdit: false })]);
    renderApp('/settings/saved-replies');
    expect(await screen.findByRole('cell', { name: /\/thanks/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'New saved reply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
