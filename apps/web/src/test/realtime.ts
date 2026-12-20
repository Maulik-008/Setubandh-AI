import type { ServerToClientEvents } from '@setubandh/shared';
import type { RealtimeSocket } from '../realtime/bind';

type Listener = (...args: unknown[]) => void;

/** A Socket.IO client stand-in for browser tests: no network, events driven by the test. */
export class FakeRealtimeSocket {
  connected = false;
  joins: string[] = [];
  /** conversation.open / conversation.close calls, in order (M1-23). */
  rooms: { event: string; conversationId: string }[] = [];
  /** conversation.typing signals sent (M1-23). */
  typing: string[] = [];
  disconnected = false;
  private listeners = new Map<string, Set<Listener>>();

  on(event: string, listener: Listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
    return this;
  }
  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  timeout() {
    return this;
  }
  emitWithAck(event: string, body: { workspaceId?: string; conversationId?: string }) {
    if (event === 'workspace:join') this.joins.push(body.workspaceId!);
    else this.rooms.push({ event, conversationId: body.conversationId! });
    return Promise.resolve({ ok: true });
  }
  emit(event: string, body: { conversationId: string }) {
    if (event === 'conversation.typing') this.typing.push(body.conversationId);
    return this;
  }
  connect() {
    return this;
  }
  disconnect() {
    this.disconnected = true;
    this.connected = false;
    return this;
  }
  /** The server accepted the handshake. */
  serverConnects() {
    this.connected = true;
    this.fire('connect');
  }
  /** The server pushed an event. */
  push<E extends keyof ServerToClientEvents>(
    event: E,
    ...args: Parameters<ServerToClientEvents[E]>
  ) {
    this.fire(event, ...args);
  }
  private fire(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  asSocket(): RealtimeSocket {
    return this as unknown as RealtimeSocket;
  }
}
