import { LinkProvider } from '@astryxdesign/core/Link';
import { forwardRef, type ComponentProps } from 'react';
import { Navigate, Link as RouterLink, Outlet, type RouteObject } from 'react-router';
import { RedirectIfSignedIn, RequireAdmin } from '../auth/guards';
import { RouteError } from '../pages/RouteError';
import { AdminLayout } from '../shell/AdminLayout';

/** Astryx links and link-buttons navigate through React Router. */
const AppLink = forwardRef<HTMLAnchorElement, ComponentProps<'a'> & { to?: string }>(
  function AppLink({ to, href, ...props }, ref) {
    const target = to ?? href ?? '/';
    if (/^[a-z]+:/i.test(target)) return <a ref={ref} href={target} {...props} />;
    return <RouterLink ref={ref} to={target} {...props} />;
  },
);

function Root() {
  return (
    <LinkProvider component={AppLink}>
      <Outlet />
    </LinkProvider>
  );
}

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => ({
  lazy: async () => ({ Component: (await load())[name] }),
});

/** Admin lite screens (M1-30 spec "Admin web"). */
export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      {
        element: <RedirectIfSignedIn />,
        children: [{ path: 'login', ...page(() => import('../pages/LoginPage'), 'LoginPage') }],
      },
      {
        element: <RequireAdmin />,
        children: [
          {
            element: <AdminLayout />,
            children: [
              { index: true, element: <Navigate to="/tenants" replace /> },
              { path: 'tenants', ...page(() => import('../pages/TenantsPage'), 'TenantsPage') },
              {
                path: 'tenants/:id/:tab?',
                ...page(() => import('../pages/TenantDetailPage'), 'TenantDetailPage'),
              },
              { path: 'webhooks', ...page(() => import('../pages/WebhooksPage'), 'WebhooksPage') },
              {
                path: 'webhooks/:id',
                ...page(() => import('../pages/WebhookDetailPage'), 'WebhookDetailPage'),
              },
              { path: 'channels', ...page(() => import('../pages/ChannelsPage'), 'ChannelsPage') },
              { path: 'signup', ...page(() => import('../pages/SignupPage'), 'SignupPage') },
              { path: 'audit', ...page(() => import('../pages/AuditPage'), 'AuditPage') },
              { path: '*', ...page(() => import('../pages/NotFoundPage'), 'NotFoundPage') },
            ],
          },
        ],
      },
    ],
  },
];
