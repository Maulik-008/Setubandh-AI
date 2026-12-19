# M1-21: Thread and composer

Ticket: M1-21
Status: in progress. Slice 1 of 4 is done (2026-12-19).
Plan: [docs/plan/01-mvp-1-unified-inbox.md §8, week 5](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- P2-07, FR-INBOX-10..13, 16, 47
- §12.1: `Idempotency-Key` on message send
- §12.2: messages, notes and canned-responses endpoints
- §12.4: `message.status`
- §13: thread and composer layout

## Problem Statement

The inbox lists conversations (M1-20), but an agent cannot read a conversation or answer it. M1-21 shows every message with who sent it and whether it arrived. It also gives the team a way to reply, to write private notes that mention teammates, and to keep saved replies.

## Slices

The ticket is well past ~600 changed lines, so it lands in four reviewable slices:

1. **Thread read path (done).** Thread API, every message type rendered, live delivery ticks.
2. **Send.** `POST /v1/conversations/:id/messages` with `Idempotency-Key`, an outbound queue in the worker using `WhatsAppSender`, `message_external_ids` written on send, failed reason plus `POST …/messages/:mid/retry`, and the composer (text, emoji, attachments, Enter to send).
3. **Notes and mentions.** The `notes` table (§11.3, RLS and an isolation test), `POST /v1/conversations/:id/notes`, notes in the thread as tint-amber "Note" cards, `@mention` picker, and a mention notification. The notification centre itself is M1-29.
4. **Saved replies.** The `canned_responses` table, CRUD with `saved_replies.manage_own` and `saved_replies.manage_shared`, the `/` picker and chips in the composer, and variables (`{{contact.first_name}}`, `{{agent.name}}`).

## Slice 1: thread read path

**Shared.**
- `messageListQuerySchema`, `threadMessageSchema` (sender, content, status, error, stored attachment) and `messageListResponseSchema`.
- The app event `message.status` and the realtime event `message.status` `{workspaceId, conversationId, messageId, status}`.

**Worker.** `applyStatus` returns the message and its new status. After the commit, the Meta event processor publishes one `message.status` per applied status. Stale (backwards) statuses publish nothing.

**API.**

| Route | Permission | Does |
|---|---|---|
| `GET /v1/conversations/:id` | any member | The conversation as a list row (the header, also for deep links); 404 when not visible |
| `GET /v1/conversations/:id/messages` | any member | Newest first by `sent_at` then `id`, keyset cursor; each message with its sender's name ("Former member" for someone who left), status, failure reason and stored attachment; 404 when not visible |

The gateway relays `message.status` to the conversation's audience as `message.status` only, because the list row does not change.

**Web.**
- `ConversationPane` shows the header from `useConversation`, which starts from the list row when one is loaded. A conversation that cannot be seen gets its own empty state.
- `Thread`:
  - Messages run oldest at the top, with day dividers.
  - It opens at the latest message and follows new ones while the reader is at the end.
  - "Load earlier messages" keeps the reader's place.
  - States: loading skeleton, error with retry, and empty.
- `MessageItem` follows §13 and the prototype:
  - Customer messages are on bordered paper at the start. An sr-only "From {name}:" names the sender.
  - Team messages sit at the end, with a label above the bubble: a teal agent name, a violet "AI", or a blue "Automation".
  - System events are a centred pill.
  - A mono meta line shows the time and delivery ticks, with the status as sr-only text.
  - A failed send shows "Not sent: {reason}".
- `MessageContent` renders every type:
  - text
  - image, sticker, video, audio or voice note, and document, through `GET /v1/attachments/:id` signed URLs, with pending and failed states
  - location, with an OpenStreetMap link
  - contact cards
  - reaction
  - list and button replies
  - template quick reply
  - unsupported
- `bindRealtime` handles `message.status` by marking only that thread stale.
- `useMarkRead` refetches the list once the read is saved. Before, a list fetched while the read was in flight kept the old count on a deep link (found in the sandbox).

### Decisions

- **Ticks refetch the thread; they do not patch it.** This is the same rule as M1-19 and M1-20. The event carries the status anyway (§12.4), so the API can switch to patching later without changing the payload.
- **Day dividers use the browser's time zone.** The workspace time zone is for business hours (M1-22, later).
- **Template, story and comment content types arrive with their tickets** (M1-22, M1-25). They are not in the stored content union yet.

### Acceptance criteria and tests (slice 1)

| Criterion | Test |
|---|---|
| Every inbound type from M1-17 renders | API: `apps/api/test/conversations.int.test.ts` "AC: every inbound type comes back…". Web: `apps/web/src/pages/app/thread.browser.test.tsx` "AC: every inbound type renders…". Sandbox: simulator text, image, voice note, document, location and unsupported through the real webhook pipeline, plus seeded list reply, contact card, quick reply, reaction and outbound messages; light, dark and phone screenshots reviewed |
| Outbound moves queued → sent → delivered → read live (the event path; sending arrives in slice 2) | Worker: `apps/worker/test/inbound-pipeline.int.test.ts` "only moves forward…" (one `message.status` per applied status). API: `realtime.int.test.ts` "relays message.status…". Web: `bind.test.ts` "refetches only the thread…"; `thread.browser.test.tsx` "AC (live ticks)…" |
| Failed message shows its reason | `thread.browser.test.tsx` "shows delivery ticks as text too, and a failed send with its reason" (Retry arrives in slice 2) |
| Paging and visibility | `conversations.int.test.ts` cursor paging and 404 or 422 cases; isolation suite: `GET /v1/conversations/:id` and `/messages`; `thread.browser.test.tsx` earlier pages and the "not available" state |
| Accessibility | `apps/web/e2e/app.spec.ts` axe sweep of an open thread at 375 and 1280 px in light and dark mode |
