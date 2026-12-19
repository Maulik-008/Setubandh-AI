import type { ServerToClientEvents } from '@setubandh/shared';
import type { RealtimeSocket } from '../realtime/bind';

type Listener = (...args: unknown[]) => void;

/** A Socket.IO client stand-in for browser tests: no network, events driven by the test. */
export class FakeRealtimeSocket {
  connected = false;
  joins: string[] = [];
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
  emitWithAck(_event: string, body: { workspaceId: string }) {
    this.joins.push(body.workspaceId);
    return Promise.resolve({ ok: true });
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
