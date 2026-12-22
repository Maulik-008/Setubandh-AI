import {
  PRESENCE_TYPING_TTL_MS,
  type PresenceTypingEvent,
  type PresenceViewersEvent,
} from '@setubandh/shared';

export interface PresencePerson {
  membershipId: string;
  name: string;
}

export interface PresenceSnapshot {
  /** Members with the thread open who are not typing. */
  viewing: PresencePerson[];
  /** Members who typed in the last PRESENCE_TYPING_TTL_MS. */
  typing: PresencePerson[];
}

const EMPTY: PresenceSnapshot = { viewing: [], typing: [] };

/**
 * Who else is in a thread (M1-23; FR-INBOX-19). Fed by `presence.viewers` and `presence.typing`;
 * read with `useSyncExternalStore`. Snapshots are cached, so the same state returns the same
 * object (React needs that), and typing entries expire on their own via a timer.
 */
export class PresenceStore {
  private viewers = new Map<string, PresencePerson[]>();
  private typing = new Map<string, Map<string, { name: string; until: number }>>();
  private cache = new Map<string, PresenceSnapshot>();
  private listeners = new Set<() => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly now: () => number = Date.now) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot(conversationId: string): PresenceSnapshot {
    return this.cache.get(conversationId) ?? EMPTY;
  }

  onViewers(event: PresenceViewersEvent) {
    this.viewers.set(event.conversationId, event.viewers);
    // Someone who left stops typing too.
    const stillHere = new Set(event.viewers.map((v) => v.membershipId));
    for (const id of this.typing.get(event.conversationId)?.keys() ?? []) {
      if (!stillHere.has(id)) this.typing.get(event.conversationId)!.delete(id);
    }
    this.refresh(event.conversationId);
  }

  onTyping(event: PresenceTypingEvent) {
    const map =
      this.typing.get(event.conversationId) ?? new Map<string, { name: string; until: number }>();
    map.set(event.membershipId, { name: event.name, until: this.now() + PRESENCE_TYPING_TTL_MS });
    this.typing.set(event.conversationId, map);
    this.refresh(event.conversationId);
    clearTimeout(this.timers.get(event.conversationId));
    this.timers.set(
      event.conversationId,
      setTimeout(() => this.refresh(event.conversationId), PRESENCE_TYPING_TTL_MS + 50),
    );
  }

  /** The thread was closed or the connection dropped: forget what we knew. */
  clear(conversationId: string) {
    this.viewers.delete(conversationId);
    this.typing.delete(conversationId);
    clearTimeout(this.timers.get(conversationId));
    this.refresh(conversationId);
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.listeners.clear();
  }

  private refresh(conversationId: string) {
    const now = this.now();
    const typingMap = this.typing.get(conversationId);
    const typing: PresencePerson[] = [];
    for (const [membershipId, entry] of typingMap ?? []) {
      if (entry.until <= now) typingMap!.delete(membershipId);
      else typing.push({ membershipId, name: entry.name });
    }
    const typingIds = new Set(typing.map((p) => p.membershipId));
    const viewing = (this.viewers.get(conversationId) ?? []).filter(
      (v) => !typingIds.has(v.membershipId),
    );
    const next = viewing.length === 0 && typing.length === 0 ? EMPTY : { viewing, typing };
    const prev = this.snapshot(conversationId);
    if (sameSnapshot(prev, next)) return;
    if (next === EMPTY) this.cache.delete(conversationId);
    else this.cache.set(conversationId, next);
    for (const listener of this.listeners) listener();
  }
}

const key = (people: PresencePerson[]) => people.map((p) => `${p.membershipId}:${p.name}`).join();
const sameSnapshot = (a: PresenceSnapshot, b: PresenceSnapshot) =>
  key(a.viewing) === key(b.viewing) && key(a.typing) === key(b.typing);
