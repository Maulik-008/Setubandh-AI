import type { AdminPermission, AdminProfile, AdminSessionResponse } from '@setubandh/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, refreshSession, restoreWaitMs, session } from '../api/client';

type SessionState =
  | { status: 'loading'; isOffline?: boolean }
  | { status: 'signedOut' }
  | { status: 'signedIn'; admin: AdminProfile };

interface SessionValue {
  state: SessionState;
  signIn: (result: AdminSessionResponse) => void;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

/** The admin session: restored from the refresh cookie on load, ended on a failed refresh. */
export function AdminSessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restore = (attempt: number) => {
      refreshSession().then(
        (result) => {
          if (!active) return;
          setState(result ? { status: 'signedIn', admin: result.admin } : { status: 'signedOut' });
        },
        () => {
          if (!active) return;
          setState({ status: 'loading', isOffline: true });
          timer = setTimeout(() => restore(attempt + 1), restoreWaitMs(attempt));
        },
      );
    };
    restore(0);
    const off = session.onSignedOut(() => {
      queryClient.clear();
      setState({ status: 'signedOut' });
    });
    return () => {
      active = false;
      clearTimeout(timer);
      off();
    };
  }, [queryClient]);

  const signIn = useCallback((result: AdminSessionResponse) => {
    session.setAccessToken(result.accessToken);
    setState({ status: 'signedIn', admin: result.admin });
  }, []);

  const signOut = useCallback(async () => {
    await api('/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    session.setAccessToken(null);
    queryClient.clear();
    setState({ status: 'signedOut' });
  }, [queryClient]);

  const value = useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useAdminSession(): SessionValue {
  const value = use(SessionContext);
  if (!value) throw new Error('useAdminSession needs AdminSessionProvider');
  return value;
}

/** What the signed-in admin's role allows. The API is the authority; this only hides buttons. */
export function useAdminCan(permission: AdminPermission): boolean {
  const { state } = useAdminSession();
  return state.status === 'signedIn' && state.admin.permissions.includes(permission);
}
