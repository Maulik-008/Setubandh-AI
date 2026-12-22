# M1-19: Realtime gateway

Ticket: M1-19
Status: done (2026-12-19)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §9, week 4](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- §12.4: Socket.IO `/rt`, auth on connect, `workspace:join`, rooms
- Inbox visibility rules (`inbox.view_all`, `inbox.view_unassigned`)
- Rule 7: payloads and logs carry ids only

## Problem Statement

M1-18 stores customer messages and publishes `message.received` on the Valkey channel `app-events`. Nothing reaches a browser yet: a second agent would see a new message only after reloading. Events must also respect visibility. An agent without "see all" must not learn that a conversation assigned to someone else just changed.

## Solution

**API (`apps/api/src/modules/realtime`).** `RealtimeGateway` attaches Socket.IO to the API's HTTP server, on namespace `/rt`, with the Redis Streams adapter on Valkey.

1. **Connect.** `handshake.auth.token` must be a valid access token. Otherwise the connection is refused with `UNAUTHENTICATED`. The socket is closed when the token expires, and the client reconnects with a fresh token, so membership is checked again at least every 15 minutes.
2. **`workspace:join {workspaceId}`.** The gateway:
   - leaves the previous workspace's rooms;
   - checks membership (`MembershipService.context`; a non-member gets `WORKSPACE_NOT_MEMBER`);
   - joins `tenant:{t}` and `member:{membershipId}`;
   - joins `tenant:{t}:inbox:all` with `inbox.view_all`, or else `tenant:{t}:inbox:unassigned` with `inbox.view_unassigned`.

   Every socket is also in `user:{userId}`.
3. **`conversation.open` / `conversation.close {conversationId}`.** These join and leave `conversation:{id}`. Opening checks visibility with `InboxAccessService.canSee`. A conversation that cannot be seen, or that belongs to another workspace, answers `NOT_FOUND`.
4. **Events.** On `message.received`, the gateway loads the conversation's assignee, then emits `message.created` and `conversation.updated` to the conversation's audience:
   - `inbox:all`;
   - the assignee's `member:` room, or `inbox:unassigned` when there is no assignee;
   - `conversation:{id}`.

   Socket.IO sends each event once per socket, even when the socket is in several of those rooms.

**Web (`apps/web/src/realtime`).** `RealtimeProvider` sits inside `WorkspaceProvider` and opens one socket per tab, through the Vite proxy (`/socket.io`, `ws: true`) in development. `bindRealtime`:
- joins the active workspace on connect and again on a workspace switch;
- on an event for the active workspace, marks `[workspaceId, 'conversations', …]` queries stale;
- after a reconnect, refetches the workspace's queries, because events sent while offline are not replayed;
- on a refused handshake or a token-expiry disconnect, refreshes the session through the cookie, then reconnects.

## Decisions

- **Every API instance relays `app-events` to its own sockets only** (`nsp.local`). The worker publishes each event once, and every instance subscribes, so a broadcast through the adapter would deliver it once per instance. The adapter still carries emits that start inside the API (later tickets).
- **Invalidate, do not patch.** The plan says the event bus "patches TanStack Query caches". Payloads carry ids only (rule 7), so there is nothing to patch with. The client marks the affected queries stale, and the REST API, which applies the permission rules again, supplies the data. M1-20/21 can patch the list order locally if refetching proves too slow.
- **Role or assignment changes reach rooms on the next join.** That means a workspace switch, a reconnect, or token expiry (at most 15 minutes). REST stays the authority, so a stale room can at worst cause a refetch that returns nothing new.
- **Socket.IO is attached once Valkey answers.** Events arrive through Valkey, so realtime has nothing to send without it. While it is unreachable, `/socket.io` answers 404 and clients retry with backoff. HTTP is unaffected.
- **No replay.** Missed events are covered by refetching on reconnect.

## Acceptance criteria and tests

| Criterion | Test |
|---|---|
| A second browser sees a new message within 2 seconds | `apps/api/test/realtime.int.test.ts` "AC: a second browser sees…" (two clients, under 2 s, exactly one event each); sandbox check with two Chromium contexts: both got `message.created` 107–187 ms after the simulator sent the message |
| An Agent without "see all" does not receive events for conversations assigned to others | `realtime.int.test.ts` "AC: an agent without "see all"…" |
| Auth, membership and visibility | `realtime.int.test.ts`: refused without a token, `WORKSPACE_NOT_MEMBER`, `conversation.open` visibility, malformed events ignored |
| Client wiring | `apps/web/src/realtime/bind.test.ts` (7 tests); `shell.browser.test.tsx` "realtime (M1-19)…" |
