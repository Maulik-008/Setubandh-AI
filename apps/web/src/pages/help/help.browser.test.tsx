import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { worker } from '../../test/msw';
import { mockSession, renderApp } from '../../test/render';

// M1-35: the four help articles, public, with the support email from the server.

describe('help articles (M1-35)', () => {
  it.each([
    ['/help/connect-whatsapp', 'Connect WhatsApp', 'Connect your number'],
    [
      '/help/connect-facebook-instagram',
      'Connect Facebook and Instagram',
      'My Instagram account is not listed',
    ],
    ['/help/invite-your-team', 'Invite your team', 'Send an invitation'],
    ['/help/24-hour-window', 'Why can’t I reply after 24 hours?', 'On WhatsApp: send a template'],
  ])('%s is published, signed out, with its sections', async (path, title, section) => {
    mockSession(false);
    renderApp(path);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: section })).toBeVisible();
    await waitFor(() => expect(document.title).toContain(title));
    expect(screen.queryByText(/\[\[|\]\]/)).toBeNull();
  });

  it('shows on-screen labels in bold, read from the app', async () => {
    mockSession(false);
    renderApp('/help/connect-whatsapp');
    await screen.findByRole('heading', { level: 1, name: 'Connect WhatsApp' });
    const steps = screen.getAllByRole('list')[1]!;
    expect(steps.tagName).toBe('OL');
    const label = within(steps).getAllByText('Connect WhatsApp')[0]!;
    expect(label.tagName).toBe('STRONG');
  });

  it('lists every article and opens one, signed in too', async () => {
    mockSession(true);
    renderApp('/help');
    expect(await screen.findByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    const main = screen.getByRole('article');
    expect(
      within(main)
        .getAllByRole('link', { name: /./ })
        .map((a) => a.getAttribute('href')),
    ).toEqual(
      expect.arrayContaining([
        '/help/connect-whatsapp',
        '/help/connect-facebook-instagram',
        '/help/invite-your-team',
        '/help/24-hour-window',
      ]),
    );
    await userEvent.click(within(main).getByRole('link', { name: 'Invite your team' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Invite your team' }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'All help articles' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  });

  it('ends with the support email', async () => {
    mockSession(false);
    renderApp('/help/24-hour-window');
    expect(await screen.findByRole('link', { name: 'privacy@example.test' })).toHaveAttribute(
      'href',
      'mailto:privacy@example.test',
    );
  });

  it('still reads when the support email cannot load', async () => {
    mockSession(false);
    worker.use(http.get('/v1/legal', () => HttpResponse.json({}, { status: 500 })));
    renderApp('/help/invite-your-team');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Send an invitation' }),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/Still stuck/)).toBeNull());
  });

  it('an unknown article is the not-found page', async () => {
    mockSession(false);
    renderApp('/help/nope');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  });

  it('is linked under the sign-in card', async () => {
    mockSession(false);
    renderApp('/login');
    const nav = await screen.findByRole('navigation', { name: 'Legal' });
    expect(within(nav).getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/help');
  });
});
