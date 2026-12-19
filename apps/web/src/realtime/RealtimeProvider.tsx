import { useQueryClient } from '@tanstack/react-query';
import { use, useEffect, useRef, type ReactNode } from 'react';
import { refreshSession, session } from '../api/client';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { bindRealtime } from './bind';
import { RealtimeConnectContext } from './connect';

/**
 * One realtime socket per tab (M1-19, requirements §12.4), kept in the active workspace's rooms.
 * Events only mark queries stale; data still comes from the REST API, so permissions are
 * checked there as well.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const connect = use(RealtimeConnectContext);
  const queryClient = useQueryClient();
  const activeId = useWorkspace().active?.id ?? null;
  const binding = useRef<ReturnType<typeof bindRealtime> | null>(null);

  useEffect(() => {
    const socket = connect();
    binding.current = bindRealtime(socket, {
      queryClient,
      // The same workspace every request carries (set by WorkspaceProvider during render).
      workspace: () => session.workspace(),
      refresh: () => refreshSession().then((s) => s !== null),
    });
    return () => {
      binding.current?.unbind();
      binding.current = null;
      socket.disconnect();
    };
  }, [connect, queryClient]);

  useEffect(() => {
    void binding.current?.join();
  }, [activeId]);

  return children;
}
