# M1-23: Assignment, status and presence

Ticket: M1-23
Status: done
Plan: [docs/plan/01-mvp-1-unified-inbox.md §3, §4.4 "Ownership and status", §9 week 5](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- FR-INBOX-19 (collision detection: "Riya is viewing / typing")
- FR-INBOX-40 (statuses, MVP 1 subset: Open and Resolved)
- FR-INBOX-41 (manual assignment to an agent; teams are M6)
- FR-INBOX-10 (system events in the thread)
- §12.4 (realtime rooms)

## Problem Statement

Several people answer one inbox. Today nobody can say "this one is mine", close a finished chat, or see that a teammate is already typing an answer. So two people answer the same customer, and finished chats stay in the open list.

## Scope

In:
- **Assign and unassign.** `POST /v1/conversations/:id/assign {membershipId | null}`.
  - Owners and Admins (`inbox.assign_any`) can assign to any active member.
  - Agents (`inbox.assign_self`) can assign only to themselves, including taking a conversation they can see from someone else. They can unassign only themselves.
  - Assigning someone else notifies them: a `notifications` row of type `assigned`, plus a realtime `notification.created`. Browser push is M1-29.
- **Resolve and reopen.** `PATCH /v1/conversations/:id {status: 'open' | 'resolved'}` needs `inbox.resolve`.
  - Resolving keeps the assignee.
  - Reopening answers 409 `CONFLICT` when the customer already has another open conversation on that channel. That case can come from data written before this ticket.
- **A new customer message reopens a resolved conversation.** The worker reopens the latest resolved conversation of that contact on that channel instead of starting a new one.
  - This changes M1-18. Requirements §7.4 do not decide either way, and the M1-23 plan criterion is explicit. The M1-18 spec gets a note.
- **"Assign to me when I reply."** This is a workspace setting, `assignOnReply`, default on, in Settings › Workspace.
  - When it is on, the first reply (text, file or template) to an unassigned conversation assigns it to the person who replied, if they have `inbox.assign_self`.
  - It is a workspace setting rather than a personal one because MVP 1 has no per-user preference store before M1-29, and Owners decide how their team works. The UI label reads "Assign a conversation to the person who replies first".
- **System events in the thread.** These are messages with `sender_type = 'system'` and content `{type: 'system', event, actorName, assigneeName}`:
  - assigned (or "took the conversation" when actor = assignee)
  - unassigned
  - resolved
  - reopened by a teammate
  - reopened by a new customer message

  They change neither the preview nor the unread count.
- **Presence (FR-INBOX-19).** People with the same thread open see "Riya is viewing" and "Riya is typing…".
  - Typing is sent at most every 3 s while the composer changes (reply or note), and it expires 6 s after the last signal.
  - The same person in two tabs counts once.
  - Presence is ephemeral: it goes through Socket.IO only, with no table and no logs of what is typed.
- **Availability** (online / away / offline) already exists in the profile menu (M1-12). The assign menu shows each member's availability next to their name. `GET /v1/members` gains `availability`.
- **Realtime correctness on reassignment.**
  - `conversation.updated` reaches both the old and the new audience, so the row leaves the old assignee's list and the Unassigned view at once.
  - Sockets that can no longer see the conversation are removed from its room.

Out:
- Pending, Snoozed, teams, labels, priority, SLA and auto-assignment rules (M6; plan §2 "Out").
- Browser push for assignment (M1-29), and automatic away on idle.

## Design

**Shared.**
- `normalised.ts`: content `system {event: 'assigned' | 'unassigned' | 'resolved' | 'reopened', actorName: string | null, assigneeName: string | null}`. A null actor on `reopened` means the customer reopened it.
- `inbox.ts`:
  - `assignConversationRequestSchema {membershipId: uuid | null}`
  - `updateConversationRequestSchema {status: 'open' | 'resolved'}` (strict)
  - `messagePreview` gets the system case
- `realtime.ts`:
  - `presence.viewers {workspaceId, conversationId, viewers: [{membershipId, name}]}`
  - `presence.typing {workspaceId, conversationId, membershipId, name}`
  - client event `conversation.typing {conversationId}`
  - `notification.created` type gains `assigned`
- `jobs.ts`: `conversation.changed` gains an optional `previousAssigneeMembershipId` (uuid or null). `notification.created` type gains `assigned`.
- `workspaces.ts`: workspace settings and the update request gain `assignOnReply`. `memberSchema` gains `availability`.

**DB.** Migration 0022:
- `tenants.assign_on_reply boolean not null default true`
- the foreign key `conversations.assignee_membership_id → memberships(id) on delete set null`, which the schema comment promised for M1-23. The index exists.
- No new tenant table, so the RLS suite is unchanged. The new endpoints go into the cross-tenant fixtures.

**API (`modules/inbox`).**
- `ConversationsController`:
  - `PATCH :id` with `inbox.resolve`
  - `POST :id/assign` with `inbox.assign_self`; the service checks `assign_any` when the target is someone else
- Both return the updated `ConversationListItem`.
- A new `OwnershipService` and repository methods, in one `withTenant` transaction:
  - conditional update
  - system message insert (`direction 'out'`, `sender_type 'system'`, status null)
  - notification insert
- After commit they publish `conversation.changed` (with the previous assignee), then `notification.created` when someone else was assigned.
- Unknown or inactive targets, and members without inbox access, answer 422 with the message "Choose an active member of this workspace."
- An agent assigning someone else answers 403 `FORBIDDEN`. A conversation that isn't visible answers 404.
- `MessagesRepository.storeOutbound` gets `assignOnReply`. In the same transaction it sets the assignee where it is null and writes the "assigned" system event 1 ms before the reply.

**Worker.** `findOrCreateConversation` reopens the latest resolved conversation (status open, `resolved_at` null). It writes a `reopened` system event 1 ms before the message. Meta's timestamps are whole seconds, so a message received just after a resolve can carry an earlier time: a reopening message is then placed 2 ms after `resolved_at` (the event 1 ms after) so the thread reads "resolved, reopened, message". The 24-hour window and `last_inbound_at` still use Meta's time. Found in the sandbox run. The unique "one unresolved" index guards races: on a conflict it re-reads the open one.

**Realtime gateway.**
- `SocketData` gains `name` and `membershipId`.
- The relay widens the audience with `previousAssigneeMembershipId` (the member room, or the unassigned room when that was null). Then it evicts sockets in the conversation room that can no longer see the conversation, and republishes viewers.
- Presence:
  - Viewers are recomputed with `fetchSockets()` on open, close and disconnect. That works across instances through the Streams adapter.
  - Typing is relayed with `socket.to(room)` only when the socket is in the room.

**Web.**
- `ConversationPane` header:
  - an `OwnershipBar` with an assign `DropdownMenu` ("Assign to me", members with an availability dot and text, "Unassign"; agents see only the actions they may take)
  - a secondary **Resolve** / **Reopen** button; the ink CTA stays the composer's Send
- `PresenceLine` under the header, in a polite live region.
- System events render through `MessageContent`.
- `Composer` signals typing.
- Settings › Workspace gets the assign-on-reply switch.
- `bind.ts` keeps presence in a small store (`usePresence(conversationId)`) and invalidates the list on `conversation.updated`, which it already does.

**Slices.**
1. Backend: shared, migration, API, worker and realtime audience.
2. Presence: gateway and web.
3. Web: ownership UI, system events and setting, then e2e and sandbox.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Agents can only assign to themselves | API int: an agent assigning another member gets 403 and nothing changes; an agent takes an unassigned one and can unassign self; an agent cannot unassign someone else (403); an admin assigns anyone; inactive target 422. Browser: an agent's menu shows only "Assign to me" |
| A new inbound message reopens a resolved conversation | worker int: an inbound for a resolved conversation reopens the same row, writes a `reopened` system event before the message, and keeps the assignee; API int: PATCH resolve / reopen, reopen conflict 409 |
| Two agents in the same conversation see each other's presence | API int (realtime): two sockets open the same conversation, each gets `presence.viewers` with the other; typing reaches the other socket only; disconnect removes the viewer; a socket not in the room cannot send typing. Browser: the presence line shows "Riya is viewing" and "Riya is typing…" from pushed events |
| Assignment writes a system event and notifies the assignee | API int: system message stored, notification row, `notification.created` published; browser: the event line renders |
| Assign to me when I reply | API int: the first reply assigns the replier when the setting is on, and does nothing when it is off or the conversation is already assigned |
| The row leaves the old assignee's list at once | API int (realtime): reassigning from agent A to B sends `conversation.updated` to A and removes A's socket from the room |

Also:
- isolation fixtures for `PATCH /v1/conversations/:id` and `POST /v1/conversations/:id/assign`;
- an e2e axe check of the header with the assign menu open, in both modes;
- a sandbox run with two signed-in members.

## Test evidence (2026-12-20)

- Unit: `pnpm test` green (web realtime 14, incl. the presence store and room tracking); `pnpm lint`, `pnpm typecheck`, `pnpm ui:audit` (0 errors).
- Integration: API 202/202 (17 in `ownership.int.test.ts`, 3 new in `messages.int.test.ts`, 4 new realtime presence tests, 2 isolation fixtures), worker 35/35 (reopen keeps the assignee, a reaction does not reopen, a reopening message with an earlier Meta time still reads after the resolve), db 32/32.
- Browser: 106/106 (6 new in `thread.browser.test.tsx`).
- e2e: `app.spec.ts` 14/14 in chromium-desktop, including the header with the assign menu open, axe clean in light and dark.
- Sandbox (`pnpm sandbox`, owner and agent signed in in two browsers): each sees "… is viewing"; the agent's typing shows to the owner and fades after the TTL; the owner assigns the agent from the menu, both threads show the system event live and one `assigned` notification is stored; the agent resolves; a new customer message reopens the same conversation with its assignee and the thread reads "assigned, resolved, reopened, message"; the presence line clears when the owner leaves. Screenshots looked at in light, dark and at 375 px.
- Availability in the menu is the member's stored availability (M1-13 sets it); it is not derived from sockets.
