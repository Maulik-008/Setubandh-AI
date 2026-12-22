import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import { mockSession, renderApp } from '../../test/render';

// M1-32: public legal pages with the operator's details from the server, signed in or out.

describe('legal pages (M1-32)', () => {
  it.each([
    ['/legal/terms', 'Terms of Service', 'Ending the service'],
    ['/legal/privacy', 'Privacy Policy', 'Grievance officer and contact'],
    ['/legal/acceptable-use', 'Acceptable Use Policy', 'Messaging people who agreed'],
  ])('%s shows its title, version and sections, signed out', async (path, title, section) => {
    mockSession(false);
    renderApp(path);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeVisible();
    expect(
      await screen.findByText(/^Version of (21 December 2026|December 21, 2026)$/),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: section })).toBeVisible();
    expect(document.title).toContain(title);
  });

  it("fills in the operator's details and links every legal page", async () => {
    mockSession(false);
    renderApp('/legal/privacy');
    expect(
      await screen.findByText(/raise a grievance with our grievance officer: Grievance Officer/),
    ).toBeVisible();
    expect(screen.getByText(/Setubandh AI \(test\) runs the service/)).toBeVisible();
    expect(screen.queryByText(/\{email\}|\{entity\}|\{grievance\}/)).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Legal' });
    await userEvent.click(within(nav).getByRole('link', { name: 'Acceptable Use Policy' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Acceptable Use Policy' }),
    ).toBeVisible();
  });

  it('is readable signed in too, and says so when the details cannot load', async () => {
    mockSession(true);
    worker.use(http.get('/v1/legal', () => HttpResponse.json({}, { status: 500 })));
    renderApp('/legal/terms');
    expect(
      await screen.findByText('This page could not load. Check your connection and try again.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  it('links the legal pages under the sign-in card', async () => {
    mockSession(false);
    renderApp('/login');
    const nav = await screen.findByRole('navigation', { name: 'Legal' });
    expect(within(nav).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
      'href',
      '/legal/privacy',
    );
  });
});

describe('data deletion page (M1-32)', () => {
  const status = (body: object, code = 200) =>
    worker.use(
      http.get('/v1/data-deletion/:code', ({ params }) =>
        HttpResponse.json(
          code === 200 ? { confirmationCode: String(params.code), ...body } : body,
          { status: code },
        ),
      ),
    );

  it('explains how to ask for deletion, with the contact details, signed out', async () => {
    mockSession(false);
    renderApp('/data-deletion');
    expect(await screen.findByRole('heading', { level: 1, name: 'Data deletion' })).toBeVisible();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Remove the connection in Facebook' }),
    ).toBeVisible();
    expect(
      screen.getByText(/Ask that business to delete them, or write to privacy@example.test/),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your request' })).toBeNull();
    expect(document.title).toContain('Data deletion');
  });

  it('shows a received request and a completed one from the code in the link', async () => {
    mockSession(false);
    status({ status: 'pending', requestedAt: '2026-12-20T10:00:00.000Z', completedAt: null });
    const view = renderApp('/data-deletion?code=K7M2Q9XR4TBA');
    expect(await screen.findByText('Confirmation code K7M2Q9XR4TBA')).toBeVisible();
    expect(
      await screen.findByText(
        /^Received on (20 December 2026|December 20, 2026)\. We are deleting the data\.$/,
      ),
    ).toBeVisible();
    view.unmount();

    status({
      status: 'completed',
      requestedAt: '2026-12-20T10:00:00.000Z',
      completedAt: '2026-12-21T02:00:00.000Z',
    });
    renderApp('/data-deletion?code=K7M2Q9XR4TBA');
    expect(
      await screen.findByText(/^Deleted on (21 December 2026|December 21, 2026)\.$/),
    ).toBeVisible();
  });

  it('says when no request has the code, and offers a retry when the status cannot load', async () => {
    mockSession(false);
    status(
      { error: { code: 'NOT_FOUND', message: 'No request has this confirmation code.' } },
      404,
    );
    const view = renderApp('/data-deletion?code=UNKNOWNCODE2');
    expect(
      await screen.findByText(
        /^No request has this confirmation code\. Check the link Facebook gave you/,
      ),
    ).toBeVisible();
    view.unmount();

    status({ error: { code: 'INTERNAL', message: 'x' } }, 500);
    renderApp('/data-deletion?code=K7M2Q9XR4TBA');
    expect(
      await screen.findByText(
        'The status could not load. Check your connection and try again.',
        {},
        { timeout: 5000 },
      ),
    ).toBeVisible();
  });
});
