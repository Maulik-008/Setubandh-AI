import { useQueryClient } from '@tanstack/react-query';
import { use, useEffect, useRef, useState, type ReactNode } from 'react';
import type { NotificationPreferencesResponse } from '@setubandh/shared';
import { refreshSession, session } from '../api/client';
import { notificationSound } from '../notifications/sound';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { bindRealtime, notificationKeys } from './bind';
import { RealtimeConnectContext } from './connect';
import { PresenceStore } from './presence';
import { RealtimeRoomsContext, type RealtimeRooms } from './presenceContext';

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
  // Who else is in the open thread (M1-23); the screens open and close its room.
  const [presence] = useState(() => new PresenceStore());
  const [rooms] = useState<RealtimeRooms>(() => ({
    presence,
    openConversation: (id) => binding.current?.openConversation(id),
    closeConversation: (id) => binding.current?.closeConversation(id),
    typing: (id) => binding.current?.typing(id),
  }));

  useEffect(() => {
    const socket = connect();
    binding.current = bindRealtime(socket, {
      queryClient,
      // The same workspace every request carries (set by WorkspaceProvider during render).
      workspace: () => session.workspace(),
      refresh: () => refreshSession().then((s) => s !== null),
      presence,
      // The sound plays with the in-app notification when its switch is on (M1-29). The
      // switches are loaded by the bell; until then nothing plays.
      onNotification: (event) => {
        const prefs = queryClient.getQueryData<NotificationPreferencesResponse>(
          notificationKeys.preferences(event.workspaceId),
        );
        const row = prefs?.preferences.find((p) => p.event === event.type);
        if (row?.channels.sound === true && row.channels.inApp === true) notificationSound.play();
      },
    });
    return () => {
      binding.current?.unbind();
      binding.current = null;
      socket.disconnect();
    };
  }, [connect, queryClient, presence]);

  useEffect(() => {
    void binding.current?.join();
  }, [activeId]);

  return <RealtimeRoomsContext value={rooms}>{children}</RealtimeRoomsContext>;
}
