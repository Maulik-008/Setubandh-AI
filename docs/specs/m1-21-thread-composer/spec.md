# M1-21: Thread and composer

Ticket: M1-21
Status: in progress. Slices 1 and 2 of 4 are done (2026-12-20).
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

## Slice 2: send and retry

### What it adds

- **Shared:** `sendMessageRequestSchema` (text up to 4,096 characters, or a file with a caption up to 1,024), `idempotencyKeySchema`, `messageParamsSchema`, `mediaKindFor`, the `outbound` queue with `message.send` jobs, the app event `message.created`, and the error `CHANNEL_DISCONNECTED` (409).
- **Database:** migration 0019 adds `message_idempotency_keys`. Columns: tenant, membership, key, message. The primary key is (tenant_id, membership_id, key). The table has RLS, FORCE RLS and a seed row in the isolation suite. Keys older than 24 hours are deleted when the same member sends again.

#### API

| Route | Permission | Behaviour |
|---|---|---|
| `POST /v1/conversations/:id/messages` | `inbox.reply` | Needs an `Idempotency-Key` header. In one transaction it stores the key, the message as `queued` and the uploaded file as a ready attachment, and updates the conversation's preview and `last_outbound_at`. It then queues `message.send` and publishes `message.created`. Answers 201. The same key from the same member answers 200 with the first message and queues nothing. 404 when the viewer cannot see the conversation; 409 for a disconnected channel or a file that is not uploaded; 422 for audio with a caption |
| `POST /v1/conversations/:id/messages/:messageId/retry` | `inbox.reply` | Moves a `failed` outbound message back to `queued`, clears the error and queues it again. 409 for any other message |

#### Worker

The worker's `MessageSendProcessor` (`apps/worker/src/modules/outbound`) sends only a `queued` message, so running a job twice sends once:
- The recipient is the contact's WhatsApp id on that channel.
- Text goes through `WhatsAppSender.sendText`. Files are read from object storage, uploaded to Meta, and sent by media id with caption and filename.
- On success it writes `message_external_ids`, so status webhooks find the message, then sets `sent` and publishes `message.status`.
- On failure, Meta's error table decides what happens. `retry: no` fails the message at once with the reason in plain words. `later`, `backoff` and `once` retry with BullMQ's exponential backoff (5 attempts) and fail on the last one.
- A disconnected channel fails the message without calling Meta.

#### Web

`Composer` is built on the Astryx `ChatComposer`:
- Enter sends and Shift+Enter adds a line.
- There is a short emoji picker and one attachment at a time, uploaded through upload-url, PUT and complete.
- The send button is the view's one ink CTA.
- The draft and its `Idempotency-Key` are kept until the server accepts the message, so a send tried again after a network error cannot post twice. Editing the draft makes a new key.

Elsewhere in the web app:
- A failed outbound message shows **Retry**.
- Without `inbox.reply`, the composer and Retry are hidden (`<Can>`), and a line says why.
- The thread stays at the latest message when the composer appears or grows.

### Decisions

- **Enter is handled by the composer, not the Astryx input.** The input empties itself after Enter even when the send then fails, and it ignores Enter for a file sent without text. `onKeyDown` with `preventDefault` is its documented hook for this.
- **Keys are per member.** Two agents using the same key send two messages. One agent cannot replay another agent's message.
- **The channel's `needs_attention` state on error 190 is left to M1-26** (channel health). The message still fails with the reason.

### Acceptance criteria and tests (slice 2)

| Criterion | Test |
|---|---|
| An outbound message moves queued → sent → delivered → read live | Worker: `inbound-pipeline.int.test.ts` "AC: a reply reaches the customer…" (fake Meta receives it; `sent` then status webhooks move it to delivered and read). API: `messages.int.test.ts` "AC: a reply is stored as queued…". Web: `thread.browser.test.tsx` "AC: Enter sends the reply…". Sandbox: a reply in the browser showed Queued, Sent, Delivered, then Read after the simulator's customer read it |
| Idempotent send | `messages.int.test.ts` "AC: the same Idempotency-Key sends once…" (two requests at the same time) and "keeps keys per member"; `thread.browser.test.tsx` "keeps the draft when a send fails…"; worker "is idempotent: a job run twice sends once" |
| Failed send shows the reason and Retry | Worker: "AC: a refused send is marked failed…", "retries a rate-limited send…", "fails without calling Meta when the channel is disconnected". API: "AC: Retry sends a failed message again…". Web: "AC: Retry sends a failed message again". Sandbox: `fail-next 131047` showed the 24-hour reason, and Retry delivered it |
| Attachments | API: "AC: sends an attached file…", "refuses a file that is not uploaded yet, and audio with a caption". Worker: "uploads an attached file to Meta…". Web: "AC: attaches a file…". Sandbox: a PDF with a caption reached the fake Meta |
| Permissions and isolation | API: 403 without `inbox.reply`, 404 for a conversation the agent cannot see; isolation suite fixtures for both POST routes; DB isolation seed for `message_idempotency_keys`. Web: "a member without Reply…" |
| Accessibility | `e2e/app.spec.ts` axe sweep (the open thread now includes the composer) at 375 and 1280 px, light and dark |
