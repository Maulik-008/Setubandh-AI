import type {
  ClientToServerEvents,
  ContactResponse,
  NotificationCreatedEvent,
  RealtimeAck,
  ServerToClientEvents,
} from '@setubandh/shared';
import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import type { PresenceStore } from './presence';

export type RealtimeSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** Query keys the realtime events refresh. Every inbox query starts with these. */
export const inboxKeys = {
  conversations: (workspaceId: string) => [workspaceId, 'conversations'] as const,
  /** One conversation's thread (M1-21): under `conversations`, so inbox events refresh it too. */
  thread: (workspaceId: string, conversationId: string) =>
    [workspaceId, 'conversations', 'thread', conversationId] as const,
  /** Its private notes (M1-21): under the thread, so refreshing the thread refreshes them. */
  notes: (workspaceId: string, conversationId: string) =>
    [workspaceId, 'conversations', 'thread', conversationId, 'notes'] as const,
  /** A contact for the panel (M1-27): under `conversations`, so inbox events refresh it. */
  contact: (workspaceId: string, contactId: string) =>
    [workspaceId, 'conversations', 'contact', contactId] as const,
  /** Home's summary (M1-28): under `conversations`, so inbox events refresh the waiting list. */
  home: (workspaceId: string) => [workspaceId, 'conversations', 'home'] as const,
  /** The workspace's channels (M1-26): Settings › Channels and the sidebar. */
  channels: (workspaceId: string) => [workspaceId, 'channels'] as const,
};

/** The bell and the switches (M1-29). Not under `conversations`: inbox events leave them alone. */
export const notificationKeys = {
  list: (workspaceId: string) => [workspaceId, 'notifications'] as const,
  preferences: (workspaceId: string) => [workspaceId, 'notification-preferences'] as const,
};

/**
 * A busy shop gets many events a minute. The first refetches at once; the rest are gathered into
 * one refetch per window, so an agent stays well inside the API's limit of 300 requests a minute.
 */
const GATHER_MS = 1500;

interface BindOptions {
  queryClient: QueryClient;
  /** The active workspace at the moment an event arrives. */
  workspace: () => string | null;
  /** Silent refresh through the cookie; false when the session is over, throws when offline. */
  refresh: () => Promise<boolean>;
  /** Delay before retrying after a refused handshake; tests pass 0. */
  retryDelayMs?: number;
  /** How long events after the first are gathered before one refetch. */
  gatherMs?: number;
  /** Who else is in the open thread (M1-23). */
  presence?: PresenceStore;
  /** A notification for me arrived (M1-29): the provider plays the sound when it is on. */
  onNotification?: (event: NotificationCreatedEvent) => void;
}

interface InboxEvent {
  workspaceId: string;
  conversationId: string;
}

/** Refetches what inbox events touched: at once for the first, then once per window. */
function gatherInboxEvents(queryClient: QueryClient, gatherMs: number) {
  let workspaceId = '';
  let changed = new Set<string>();
  let statusMoved = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Per query under `conversations`: did these events touch it? Unknown kinds say yes. */
  const isTouched = (query: Query, ids: Set<string>, threads: Set<string>) => {
    const [, , kind, id, part] = query.queryKey as (string | undefined)[];
    // Notes have their own event.
    if (kind === 'thread') return part !== 'notes' && (ids.has(id!) || threads.has(id!));
    if (ids.size === 0) return false;
    if (kind === 'one') return ids.has(id!);
    if (kind === 'contact') {
      const contact = query.state.data as ContactResponse | undefined;
      return !contact || contact.conversations.some((c) => ids.has(c.id));
    }
    return true;
  };

  /** A list that has loaded many pages refetches them all, so it waits that much longer. */
  const loadedPages = () =>
    Math.max(
      1,
      ...queryClient
        .getQueryCache()
        .findAll({ queryKey: inboxKeys.conversations(workspaceId), type: 'active' })
        .map(
          (q) => (q.state.data as Partial<InfiniteData<unknown>> | undefined)?.pages?.length ?? 0,
        ),
    );

  const flush = () => {
    timer = undefined;
    if (changed.size === 0 && statusMoved.size === 0) return;
    const [ids, threads] = [changed, statusMoved];
    changed = new Set();
    statusMoved = new Set();
    void queryClient.invalidateQueries({
      queryKey: inboxKeys.conversations(workspaceId),
      predicate: (query) => isTouched(query, ids, threads),
    });
    timer = setTimeout(flush, gatherMs * loadedPages());
  };

  const add = (set: () => Set<string>, event: InboxEvent) => {
    if (event.workspaceId !== workspaceId) {
      // Another workspace is open now: what was gathered for the last one no longer matters here.
      clearTimeout(timer);
      timer = undefined;
      changed = new Set();
      statusMoved = new Set();
      workspaceId = event.workspaceId;
    }
    set().add(event.conversationId);
    if (!timer) flush();
  };

  return {
    changed: (event: InboxEvent) => add(() => changed, event),
    statusMoved: (event: InboxEvent) => add(() => statusMoved, event),
    stop: () => clearTimeout(timer),
  };
}

/**
 * Wires one socket to the query cache (M1-19):
 * - on (re)connect, join the active workspace; after a reconnect, refetch what is on screen,
 *   because events sent while offline are not replayed;
 * - `message.created` / `conversation.updated` mark the lists and that conversation stale, in
 *   bursts (`GATHER_MS`); other open threads are left alone;
 * - a refused handshake, or the server closing the socket when the token expires, refreshes the
 *   session and reconnects with the new token.
 * Returns `join`, to call when the active workspace changes, and `unbind`.
 */
export function bindRealtime(socket: RealtimeSocket, options: BindOptions) {
  const { queryClient, workspace } = options;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  let connectedBefore = false;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const join = (): Promise<RealtimeAck | null> => {
    const id = workspace();
    if (!id || !socket.connected) return Promise.resolve(null);
    return socket
      .timeout(10_000)
      .emitWithAck('workspace:join', { workspaceId: id })
      .catch(() => null);
  };

  const closeRoom = (conversationId: string) => {
    options.presence?.clear(conversationId);
    if (!socket.connected) return;
    void socket
      .timeout(10_000)
      .emitWithAck('conversation.close', { conversationId })
      .catch(() => null);
  };

  const reauthenticate = (delayMs = retryDelayMs) => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      options.refresh().then(
        (ok) => {
          if (ok && !stopped) socket.connect();
        },
        // The API could not be reached: the session may still be good, so try again, slower.
        () => reauthenticate(Math.min(Math.max(delayMs, 500) * 2, 30_000)),
      );
    }, delayMs);
  };

  // The thread on screen (M1-23): its room carries presence; joined again after a reconnect.
  let openId: string | null = null;
  const openRoom = () => {
    if (!openId || !socket.connected) return;
    void socket
      .timeout(10_000)
      .emitWithAck('conversation.open', { conversationId: openId })
      .catch(() => null);
  };

  const onConnect = () => {
    void join().then(openRoom);
    if (connectedBefore) {
      const id = workspace();
      if (id) void queryClient.invalidateQueries({ queryKey: [id] });
    }
    connectedBefore = true;
  };
  const onConnectError = (error: Error) => {
    // Other errors (network) are retried by Socket.IO itself.
    if (error.message === 'UNAUTHENTICATED') reauthenticate();
  };
  const onDisconnect = (reason: string) => {
    if (openId) options.presence?.clear(openId);
    // The server closes the socket when the access token expires; Socket.IO does not retry that.
    if (reason === 'io server disconnect') reauthenticate();
  };
  const inbox = gatherInboxEvents(queryClient, options.gatherMs ?? GATHER_MS);
  const onInboxEvent = (event: InboxEvent) => {
    if (event.workspaceId === workspace()) inbox.changed(event);
  };

  socket.on('connect', onConnect);
  socket.on('connect_error', onConnectError);
  socket.on('disconnect', onDisconnect);
  // Only the ticks moved: refetch that thread, not the list (M1-21).
  const onStatus = (event: InboxEvent) => {
    if (event.workspaceId === workspace()) inbox.statusMoved(event);
  };

  socket.on('message.created', onInboxEvent);
  socket.on('conversation.updated', onInboxEvent);
  socket.on('message.status', onStatus);
  // A teammate added a note: refetch only that conversation's notes.
  const onNote = (event: { workspaceId: string; conversationId: string }) => {
    if (event.workspaceId !== workspace()) return;
    void queryClient.invalidateQueries({
      queryKey: inboxKeys.notes(event.workspaceId, event.conversationId),
    });
  };
  socket.on('note.created', onNote);
  // A channel's health changed (M1-26): its card, and threads that show its status, refetch.
  const onChannelHealth: ServerToClientEvents['channel.health'] = (event) => {
    if (event.workspaceId !== workspace()) return;
    void queryClient.invalidateQueries({ queryKey: inboxKeys.channels(event.workspaceId) });
    void queryClient.invalidateQueries({ queryKey: inboxKeys.conversations(event.workspaceId) });
  };
  socket.on('channel.health', onChannelHealth);
  const onViewers: ServerToClientEvents['presence.viewers'] = (event) => {
    if (event.workspaceId === workspace()) options.presence?.onViewers(event);
  };
  const onTyping: ServerToClientEvents['presence.typing'] = (event) => {
    if (event.workspaceId === workspace()) options.presence?.onTyping(event);
  };
  socket.on('presence.viewers', onViewers);
  socket.on('presence.typing', onTyping);
  // A notification for me (M1-29): the bell refetches, the provider may play the sound.
  const onNotification: ServerToClientEvents['notification.created'] = (event) => {
    if (event.workspaceId !== workspace()) return;
    void queryClient.invalidateQueries({ queryKey: notificationKeys.list(event.workspaceId) });
    options.onNotification?.(event);
  };
  socket.on('notification.created', onNotification);

  return {
    join,
    /** A thread is on screen: join its room (one at a time per tab). */
    openConversation: (conversationId: string) => {
      if (openId && openId !== conversationId) closeRoom(openId);
      openId = conversationId;
      openRoom();
    },
    closeConversation: (conversationId: string) => {
      if (openId !== conversationId) return;
      openId = null;
      closeRoom(conversationId);
    },
    /** Fire and forget; the caller throttles (PRESENCE_TYPING_THROTTLE_MS). */
    typing: (conversationId: string) => {
      if (socket.connected && openId === conversationId) {
        socket.emit('conversation.typing', { conversationId });
      }
    },
    unbind: () => {
      stopped = true;
      clearTimeout(retryTimer);
      inbox.stop();
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
      socket.off('disconnect', onDisconnect);
      socket.off('message.created', onInboxEvent);
      socket.off('conversation.updated', onInboxEvent);
      socket.off('message.status', onStatus);
      socket.off('note.created', onNote);
      socket.off('channel.health', onChannelHealth);
      socket.off('presence.viewers', onViewers);
      socket.off('presence.typing', onTyping);
      socket.off('notification.created', onNotification);
    },
  };
}
