import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import { FullPageSpinner } from '../components/FullPageSpinner';
import { useAdminSession } from './AdminSession';

/** Only same-app paths are allowed after sign-in (no open redirect). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')
    ? next
    : '/';
}

export function RequireAdmin() {
  const { state } = useAdminSession();
  const location = useLocation();
  if (state.status === 'loading') return <FullPageSpinner isOffline={state.isOffline} />;
  if (state.status === 'signedOut') {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <Outlet />;
}

export function RedirectIfSignedIn() {
  const { state } = useAdminSession();
  const [params] = useSearchParams();
  if (state.status === 'loading') return <FullPageSpinner isOffline={state.isOffline} />;
  if (state.status === 'signedIn') return <Navigate to={safeNext(params.get('next'))} replace />;
  return <Outlet />;
}
