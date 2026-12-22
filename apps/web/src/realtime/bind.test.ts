import { QueryClient } from '@tanstack/react-query';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { bindRealtime, type RealtimeSocket } from './bind';
import { PresenceStore } from './presence';

/** The parts of a Socket.IO client the binding uses, driven by hand. */
class FakeSocket extends EventEmitter {
  connected = false;
  joins: string[] = [];
  connects = 0;
  timeout() {
    return this;
  }
  rooms: string[] = [];
  emitWithAck(event: string, body: { workspaceId?: string; conversationId?: string }) {
    if (event === 'workspace:join') this.joins.push(body.workspaceId!);
    else this.rooms.push(`${event} ${body.conversationId}`);
    return Promise.resolve({ ok: true });
  }
  connect() {
    this.connects += 1;
  }
  serverConnects() {
    this.connected = true;
    this.emit('connect');
  }
}

const setup = (workspace: { id: string | null } = { id: 'ws-a' }) => {
  const socket = new FakeSocket();
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
  const refresh = vi.fn(() => Promise.resolve(true));
  const presence = new PresenceStore();
  const binding = bindRealtime(socket as unknown as RealtimeSocket, {
    queryClient,
    workspace: () => workspace.id,
    refresh,
    retryDelayMs: 0,
    presence,
  });
  const keys = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  return { queryClient, invalidate, socket, binding, refresh, keys, workspace, presence };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('bindRealtime (M1-19)', () => {
  it('joins the active workspace on connect, and again when it changes', async () => {
    const { socket, binding, workspace } = setup();
    socket.serverConnects();
    workspace.id = 'ws-b';
    await binding.join();
    expect(socket.joins).toEqual(['ws-a', 'ws-b']);
  });

  it('does not join while disconnected or without a workspace', async () => {
    const { socket, binding, workspace } = setup({ id: null });
    socket.serverConnects();
    workspace.id = 'ws-a';
    socket.connected = false;
    expect(await binding.join()).toBeNull();
    expect(socket.joins).toEqual([]);
  });

  /** Seeds the inbox queries, sends events, and says which became stale. */
  const inboxAfter = (send: (socket: FakeSocket) => void) => {
    const { socket, queryClient, invalidate } = setup();
    invalidate.mockRestore();
    const base = ['ws-a', 'conversations'];
    const keys = {
      list: [...base, 'list', { view: 'all' }],
      counts: [...base, 'counts', null],
      home: [...base, 'home'],
      one: [...base, 'one', 'c1'],
      thread: [...base, 'thread', 'c1'],
      notes: [...base, 'thread', 'c1', 'notes'],
      contact: [...base, 'contact', 'p1'],
      otherThread: [...base, 'thread', 'c2'],
      otherOne: [...base, 'one', 'c2'],
      otherContact: [...base, 'contact', 'p2'],
      elsewhere: ['ws-b', 'conversations', 'counts', null],
    };
    for (const key of Object.values(keys)) queryClient.setQueryData(key, {});
    queryClient.setQueryData(keys.contact, { conversations: [{ id: 'c1' }] });
    queryClient.setQueryData(keys.otherContact, { conversations: [{ id: 'c2' }] });
    socket.serverConnects();
    send(socket);
    const stale = () =>
      Object.entries(keys)
        .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
        .map(([name]) => name);
    return { stale, queryClient, keys, socket };
  };
  const created = (conversationId: string, workspaceId = 'ws-a') => ({
    workspaceId,
    conversationId,
    messageId: 'm1',
  });

  it('an event marks the lists and its own conversation stale, not the other threads', () => {
    expect(inboxAfter((s) => s.emit('message.created', created('c1'))).stale()).toEqual([
      'list',
      'counts',
      'home',
      'one',
      'thread',
      'contact',
    ]);
    expect(inboxAfter((s) => s.emit('conversation.updated', created('c2'))).stale()).toEqual([
      'list',
      'counts',
      'home',
      'otherThread',
      'otherOne',
      'otherContact',
    ]);
    expect(inboxAfter((s) => s.emit('message.created', created('c1', 'ws-other'))).stale()).toEqual(
      [],
    );
  });

  it('refetches only the thread when a message status moves (M1-21)', () => {
    const { stale } = inboxAfter((s) =>
      s.emit('message.status', { ...created('c1'), status: 'delivered' }),
    );
    expect(stale()).toEqual(['thread']);
  });

  it('a burst of events costs two refetches: one at once and one for the rest', () => {
    vi.useFakeTimers();
    try {
      const { socket, invalidate, queryClient } = setup();
      socket.serverConnects();
      for (let i = 0; i < 50; i += 1) socket.emit('message.created', created(`c${i}`));
      expect(invalidate).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1500);
      expect(invalidate).toHaveBeenCalledTimes(2);
      // The second one covers every conversation of the burst.
      const { predicate } = invalidate.mock.calls[1]![0]!;
      queryClient.setQueryData(['ws-a', 'conversations', 'thread', 'c49'], {});
      const query = queryClient.getQueryCache().find({
        queryKey: ['ws-a', 'conversations', 'thread', 'c49'],
      });
      expect(predicate!(query as never)).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(invalidate).toHaveBeenCalledTimes(2);
      // Quiet again, so the next event is live at once.
      socket.emit('message.created', created('c1'));
      expect(invalidate).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('events gathered for one workspace are dropped when another one is opened', () => {
    vi.useFakeTimers();
    try {
      const { socket, invalidate, workspace } = setup();
      socket.serverConnects();
      socket.emit('message.created', created('c1'));
      socket.emit('message.created', created('c2'));
      workspace.id = 'ws-b';
      socket.emit('message.created', created('c3', 'ws-b'));
      vi.advanceTimersByTime(5000);
      expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual([
        ['ws-a', 'conversations'],
        ['ws-b', 'conversations'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refetches only that conversation’s notes when a teammate adds one (M1-21)', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    socket.emit('note.created', { workspaceId: 'ws-a', conversationId: 'c1', noteId: 'n1' });
    socket.emit('note.created', { workspaceId: 'ws-b', conversationId: 'c2', noteId: 'n2' });
    expect(keys()).toEqual([['ws-a', 'conversations', 'thread', 'c1', 'notes']]);
  });

  it('refetches the channels and the inbox when a channel’s health changes (M1-26)', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    socket.emit('channel.health', {
      workspaceId: 'ws-a',
      channelId: 'ch1',
      status: 'needs_attention',
    });
    socket.emit('channel.health', {
      workspaceId: 'ws-b',
      channelId: 'ch2',
      status: 'disconnected',
    });
    expect(keys()).toEqual([
      ['ws-a', 'channels'],
      ['ws-a', 'conversations'],
    ]);
  });

  it('refetches the workspace after a reconnect, not on the first connect', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    expect(keys()).toEqual([]);
    socket.connected = false;
    socket.emit('disconnect', 'transport close');
    socket.serverConnects();
    expect(keys()).toEqual([['ws-a']]);
  });

  it('keeps trying to refresh while the API cannot be reached', async () => {
    vi.useFakeTimers();
    try {
      const { socket, refresh } = setup();
      refresh
        .mockRejectedValueOnce(new Error('offline'))
        .mockRejectedValueOnce(new Error('offline'));
      socket.emit('connect_error', new Error('UNAUTHENTICATED'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refresh).toHaveBeenCalledTimes(3);
      expect(socket.connects).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes the session and reconnects when the token is refused or expires', async () => {
    const { socket, refresh } = setup();
    socket.emit('connect_error', new Error('UNAUTHENTICATED'));
    await tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(socket.connects).toBe(1);

    socket.emit('disconnect', 'io server disconnect');
    await tick();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(socket.connects).toBe(2);

    // Network trouble is retried by Socket.IO itself.
    socket.emit('connect_error', new Error('websocket error'));
    socket.emit('disconnect', 'transport close');
    await tick();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stays disconnected when the session is over', async () => {
    const { socket, refresh } = setup();
    refresh.mockResolvedValueOnce(false);
    socket.emit('connect_error', new Error('UNAUTHENTICATED'));
    await tick();
    expect(socket.connects).toBe(0);
  });

  it('stops reacting after unbind', async () => {
    const { socket, binding, refresh, keys } = setup();
    binding.unbind();
    socket.emit('connect_error', new Error('UNAUTHENTICATED'));
    socket.emit('message.created', { workspaceId: 'ws-a', conversationId: 'c', messageId: 'm' });
    await tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
  });
});

describe('conversation rooms and presence (M1-23)', () => {
  it('joins the open thread after the workspace, switches rooms, and joins again after a reconnect', async () => {
    const { socket, binding } = setup();
    binding.openConversation('c-1'); // not connected yet: nothing sent
    expect(socket.rooms).toEqual([]);
    socket.serverConnects();
    await tick();
    expect(socket.joins).toEqual(['ws-a']);
    expect(socket.rooms).toEqual(['conversation.open c-1']);
    binding.openConversation('c-2');
    expect(socket.rooms.slice(1)).toEqual(['conversation.close c-1', 'conversation.open c-2']);
    socket.connected = false;
    socket.emit('disconnect', 'transport close');
    socket.serverConnects();
    await tick();
    expect(socket.rooms.at(-1)).toBe('conversation.open c-2');
    binding.closeConversation('c-1'); // not the open one: ignored
    binding.closeConversation('c-2');
    expect(socket.rooms.at(-1)).toBe('conversation.close c-2');
  });

  it('sends typing only for the open thread while connected', () => {
    const { socket, binding } = setup();
    const sent = vi.spyOn(socket, 'emit');
    socket.serverConnects();
    binding.openConversation('c-1');
    binding.typing('c-1');
    binding.typing('c-9');
    expect(sent.mock.calls.filter(([e]) => e === 'conversation.typing')).toEqual([
      ['conversation.typing', { conversationId: 'c-1' }],
    ]);
  });

  it('feeds presence events of the active workspace into the store, and clears it on disconnect', () => {
    const { socket, binding, presence } = setup();
    socket.serverConnects();
    binding.openConversation('c-1');
    socket.emit('presence.viewers', {
      workspaceId: 'ws-a',
      conversationId: 'c-1',
      viewers: [{ membershipId: 'm-2', name: 'Riya' }],
    });
    socket.emit('presence.viewers', {
      workspaceId: 'ws-other',
      conversationId: 'c-1',
      viewers: [],
    });
    expect(presence.snapshot('c-1').viewing).toEqual([{ membershipId: 'm-2', name: 'Riya' }]);
    socket.connected = false;
    socket.emit('disconnect', 'transport close');
    expect(presence.snapshot('c-1')).toEqual({ viewing: [], typing: [] });
  });
});

describe('PresenceStore (M1-23)', () => {
  it('shows typing for 6 seconds after the last signal, and a typist is not also listed as viewing', () => {
    vi.useFakeTimers();
    try {
      let now = 1_000;
      const store = new PresenceStore(() => now);
      const changes = vi.fn();
      store.subscribe(changes);
      store.onViewers({
        workspaceId: 'w',
        conversationId: 'c',
        viewers: [
          { membershipId: 'a', name: 'Asha' },
          { membershipId: 'r', name: 'Riya' },
        ],
      });
      store.onTyping({ workspaceId: 'w', conversationId: 'c', membershipId: 'r', name: 'Riya' });
      expect(store.snapshot('c')).toEqual({
        viewing: [{ membershipId: 'a', name: 'Asha' }],
        typing: [{ membershipId: 'r', name: 'Riya' }],
      });
      const same = store.snapshot('c');
      expect(store.snapshot('c')).toBe(same); // stable for useSyncExternalStore
      now += 6_100;
      vi.advanceTimersByTime(6_100);
      expect(store.snapshot('c').typing).toEqual([]);
      expect(store.snapshot('c').viewing.map((v) => v.name)).toEqual(['Asha', 'Riya']);
      expect(changes).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops showing someone typing once they leave the thread', () => {
    const store = new PresenceStore();
    store.onTyping({ workspaceId: 'w', conversationId: 'c', membershipId: 'r', name: 'Riya' });
    store.onViewers({ workspaceId: 'w', conversationId: 'c', viewers: [] });
    expect(store.snapshot('c')).toEqual({ viewing: [], typing: [] });
    store.dispose();
  });
});
