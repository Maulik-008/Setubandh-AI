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
    expect(await screen.findByText(/^Version of (21 December 2026|December 21, 2026)$/)).toBeVisible();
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
