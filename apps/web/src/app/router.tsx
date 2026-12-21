import { LinkProvider } from '@astryxdesign/core/Link';
import { forwardRef, type ComponentProps } from 'react';
import {
  Navigate,
  Link as RouterLink,
  Outlet,
  ScrollRestoration,
  type RouteObject,
} from 'react-router';
import { RedirectIfSignedIn, RequireAuth } from '../auth/guards';
import { AuthLayout } from '../pages/auth/AuthLayout';
import { HELP_SLUGS, helpPath } from '../pages/help/slugs';
import { NotFoundPage } from '../pages/NotFoundPage';
import { RouteError } from '../pages/RouteError';
import { AppLayout } from '../shell/AppLayout';

/** Astryx links and link-buttons navigate through React Router (no full page loads). */
const AppLink = forwardRef<HTMLAnchorElement, ComponentProps<'a'> & { to?: string }>(
  function AppLink({ to, href, ...props }, ref) {
    const target = to ?? href ?? '/';
    // External and protocol links stay plain anchors.
    if (/^[a-z]+:/i.test(target)) return <a ref={ref} href={target} {...props} />;
    return <RouterLink ref={ref} to={target} {...props} />;
  },
);

function Root() {
  return (
    <LinkProvider component={AppLink}>
      <ScrollRestoration />
      <Outlet />
    </LinkProvider>
  );
}

/** Lazy route: each screen is its own chunk (requirements §13.2). */
const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => ({
  lazy: async () => ({ Component: (await load())[name] }),
});

/** Every screen and every tab has a URL (M1-13 AC). */
export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      {
        element: <RedirectIfSignedIn />,
        children: [
          {
            element: <AuthLayout />,
            children: [
              { path: 'login', ...page(() => import('../pages/auth/LoginPage'), 'LoginPage') },
              { path: 'signup', ...page(() => import('../pages/auth/SignupPage'), 'SignupPage') },
              { path: 'forgot', ...page(() => import('../pages/auth/ForgotPage'), 'ForgotPage') },
              {
                path: '2fa',
                ...page(() => import('../pages/auth/TwoFactorPage'), 'TwoFactorPage'),
              },
            ],
          },
        ],
      },
      {
        // Legal pages (M1-32) and help (M1-35) are public and work signed in or out.
        lazy: async () => ({ Component: (await import('../pages/legal/LegalLayout')).LegalLayout }),
        children: [
          { path: 'legal/terms', ...page(() => import('../pages/legal/LegalPage'), 'TermsPage') },
          {
            path: 'legal/privacy',
            ...page(() => import('../pages/legal/LegalPage'), 'PrivacyPage'),
          },
          {
            path: 'legal/acceptable-use',
            ...page(() => import('../pages/legal/LegalPage'), 'AcceptableUsePage'),
          },
          {
            path: 'data-deletion',
            ...page(() => import('../pages/legal/DataDeletionPage'), 'DataDeletionPage'),
          },
          // Help articles (M1-35): one route each, so an unknown slug is the not-found page.
          { path: 'help', ...page(() => import('../pages/help/HelpPage'), 'HelpIndexPage') },
          ...HELP_SLUGS.map((slug) => ({
            path: helpPath(slug).slice(1),
            lazy: async () => {
              const { HelpArticlePage } = await import('../pages/help/HelpPage');
              return { Component: () => <HelpArticlePage slug={slug} /> };
            },
          })),
        ],
      },
      {
        // Links from emails work signed in or out.
        element: <AuthLayout />,
        children: [
          { path: 'verify', ...page(() => import('../pages/auth/VerifyPage'), 'VerifyPage') },
          { path: 'reset', ...page(() => import('../pages/auth/ResetPage'), 'ResetPage') },
          { path: 'invite', ...page(() => import('../pages/auth/InvitePage'), 'InvitePage') },
        ],
      },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <AppLayout />,
            children: [
              { index: true, ...page(() => import('../pages/app/HomePage'), 'HomePage') },
              {
                // One route, so opening a conversation keeps the list (and its scroll) mounted.
                path: 'inbox/:conversationId?',
                ...page(() => import('../pages/app/InboxPage'), 'InboxPage'),
              },
              {
                path: 'settings',
                ...page(() => import('../pages/settings/SettingsLayout'), 'SettingsLayout'),
                children: [
                  { index: true, element: <Navigate to="/settings/workspace" replace /> },
                  {
                    path: 'workspace',
                    ...page(
                      () => import('../pages/settings/WorkspaceSettingsPage'),
                      'WorkspaceSettingsPage',
                    ),
                  },
                  {
                    path: 'members',
                    ...page(
                      () => import('../pages/settings/MembersSettingsPage'),
                      'MembersSettingsPage',
                    ),
                  },
                  {
                    path: 'channels',
                    ...page(
                      () => import('../pages/settings/ChannelsSettingsPage'),
                      'ChannelsSettingsPage',
                    ),
                  },
                  {
                    path: 'saved-replies',
                    ...page(
                      () => import('../pages/settings/SavedRepliesSettingsPage'),
                      'SavedRepliesSettingsPage',
                    ),
                  },
                  {
                    path: 'profile',
                    ...page(
                      () => import('../pages/settings/ProfileSettingsPage'),
                      'ProfileSettingsPage',
                    ),
                  },
                ],
              },
            ],
          },
        ],
      },
      ...(import.meta.env.DEV || import.meta.env.MODE === 'e2e'
        ? [
            {
              path: 'dev/design-system',
              ...page(() => import('../design-system/DesignSystemPage'), 'DesignSystemPage'),
            },
          ]
        : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
