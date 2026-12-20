import { QueryClient } from '@tanstack/react-query';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { bindRealtime, type RealtimeSocket } from './bind';

/** The parts of a Socket.IO client the binding uses, driven by hand. */
class FakeSocket extends EventEmitter {
  connected = false;
  joins: string[] = [];
  connects = 0;
  timeout() {
    return this;
  }
  emitWithAck(_event: string, body: { workspaceId: string }) {
    this.joins.push(body.workspaceId);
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
  const binding = bindRealtime(socket as unknown as RealtimeSocket, {
    queryClient,
    workspace: () => workspace.id,
    refresh,
    retryDelayMs: 0,
  });
  const keys = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  return { socket, binding, refresh, keys, workspace };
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

  it('marks the inbox queries of the active workspace stale on each event', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    socket.emit('message.created', { workspaceId: 'ws-a', conversationId: 'c1', messageId: 'm1' });
    socket.emit('conversation.updated', { workspaceId: 'ws-a', conversationId: 'c1' });
    socket.emit('message.created', {
      workspaceId: 'ws-other',
      conversationId: 'c',
      messageId: 'm',
    });
    expect(keys()).toEqual([
      ['ws-a', 'conversations'],
      ['ws-a', 'conversations'],
    ]);
  });

  it('refetches only the thread when a message status moves (M1-21)', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    socket.emit('message.status', {
      workspaceId: 'ws-a',
      conversationId: 'c1',
      messageId: 'm1',
      status: 'delivered',
    });
    expect(keys()).toEqual([['ws-a', 'conversations', 'thread', 'c1']]);
  });

  it('refetches only that conversation’s notes when a teammate adds one (M1-21)', () => {
    const { socket, keys } = setup();
    socket.serverConnects();
    socket.emit('note.created', { workspaceId: 'ws-a', conversationId: 'c1', noteId: 'n1' });
    socket.emit('note.created', { workspaceId: 'ws-b', conversationId: 'c2', noteId: 'n2' });
    expect(keys()).toEqual([['ws-a', 'conversations', 'thread', 'c1', 'notes']]);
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
