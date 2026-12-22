import { PRESENCE_TYPING_THROTTLE_MS } from '@setubandh/shared';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { PresenceSnapshot, PresenceStore } from './presence';

export interface RealtimeRooms {
  presence: PresenceStore;
  openConversation: (conversationId: string) => void;
  closeConversation: (conversationId: string) => void;
  typing: (conversationId: string) => void;
}

/** Set by RealtimeProvider; null outside it (screens then show no presence). */
export const RealtimeRoomsContext = createContext<RealtimeRooms | null>(null);

const NONE: PresenceSnapshot = { viewing: [], typing: [] };
const noop = () => () => undefined;

/**
 * Joins the thread's room while it is on screen and returns who else is in it (M1-23,
 * FR-INBOX-19): `me` (my membership) is left out.
 */
export function useConversationPresence(
  conversationId: string,
  me: string | null,
): PresenceSnapshot {
  const rooms = use(RealtimeRoomsContext);
  useEffect(() => {
    if (!rooms) return;
    rooms.openConversation(conversationId);
    return () => rooms.closeConversation(conversationId);
  }, [rooms, conversationId]);
  const all = useSyncExternalStore(rooms ? rooms.presence.subscribe : noop, () =>
    rooms ? rooms.presence.snapshot(conversationId) : NONE,
  );
  return useMemo(
    () => ({
      viewing: all.viewing.filter((p) => p.membershipId !== me),
      typing: all.typing.filter((p) => p.membershipId !== me),
    }),
    [all, me],
  );
}

/** Call on every keystroke; it tells the room at most every PRESENCE_TYPING_THROTTLE_MS. */
export function useTypingSignal(conversationId: string): () => void {
  const rooms = use(RealtimeRoomsContext);
  const last = useRef(0);
  return useCallback(() => {
    const now = Date.now();
    if (!rooms || now - last.current < PRESENCE_TYPING_THROTTLE_MS) return;
    last.current = now;
    rooms.typing(conversationId);
  }, [rooms, conversationId]);
}
