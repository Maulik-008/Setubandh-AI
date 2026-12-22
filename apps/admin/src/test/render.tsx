import { render } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import type { AdminRole } from '@setubandh/shared';
import { AppProviders, createQueryClient } from '../app/AppProviders';
import { routes } from '../app/router';
import { session } from '../api/client';
import { adminSession } from './fixtures';
import { worker } from './msw';

export const apiError = (status: number, code: string, message: string, details?: object) =>
  HttpResponse.json({ error: { code, message, details, requestId: 'req-test' } }, { status });

/** Signed in as this role (refresh succeeds), or signed out (refresh answers 401). */
export function mockSession(role: AdminRole | null) {
  worker.use(
    http.post('/admin/auth/refresh', () =>
      role ? HttpResponse.json(adminSession(role)) : apiError(401, 'UNAUTHENTICATED', 'Sign in.'),
    ),
    http.post('/admin/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
}

export function renderApp(path: string) {
  session.setAccessToken(null);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  render(
    <AppProviders queryClient={client}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}
