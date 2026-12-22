# M1-21: Thread and composer

Ticket: M1-21
Status: done (2026-12-20). All four slices are built and tested; the real-Meta check of sending is part of `docs/guides/meta-dev-setup.md` §6a.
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
2. **Send (done).** `POST /v1/conversations/:id/messages` with `Idempotency-Key`, an outbound queue in the worker using `WhatsAppSender`, `message_external_ids` written on send, failed reason plus `POST …/messages/:mid/retry`, and the composer (text, emoji, attachments, Enter to send).
3. **Notes and mentions (done).** The `notes` table (§11.3, RLS and an isolation test), `POST /v1/conversations/:id/notes`, notes in the thread as tint-amber "Note" cards, `@mention` picker, and a mention notification. The notification centre itself is M1-29.
4. **Saved replies (done).** The `canned_responses` table, CRUD with `saved_replies.manage_own` and `saved_replies.manage_shared`, the `/` picker and chips in the composer, and variables (`{{contact.first_name}}`, `{{agent.name}}`).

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
| `POST /v1/conversations/:id/messages` | `inbox.reply` | Needs an `Idempotency-Key` header. In one transaction it stores the key, the message as `queued` and the uploaded file as a ready attachment, and updates the conversation's preview and `last_outbound_at`. It then queues `message.send` and publishes `message.created`. Answers 201. The same key from the same member answers 200 with the first message; while that message still waits, its job is queued again under the same job id, so a lost job is replaced and a waiting one is not doubled. When the queue cannot be reached, the message is stored as `failed` with Retry instead of waiting forever. 404 when the viewer cannot see the conversation; 409 for a disconnected channel or a file that is not uploaded; 422 for audio with a caption |
| `POST /v1/conversations/:id/messages/:messageId/retry` | `inbox.reply` | Moves a `failed` outbound message back to `queued`, clears the error and queues it again. 409 for any other message |

#### Worker

The worker's `MessageSendProcessor` (`apps/worker/src/modules/outbound`) sends only a `queued` message, so running a job twice sends once:
- The recipient is the contact's WhatsApp id on that channel.
- Text goes through `WhatsAppSender.sendText`. Files are read from object storage, uploaded to Meta, and sent by media id with caption and filename.
- On success it writes `message_external_ids`, so status webhooks find the message, then sets `sent` and publishes `message.status`.
- Up to 10 messages are sent side by side, so one slow answer from Meta does not hold up other workspaces. A reply waits (up to 10 seconds) while an earlier one in the same conversation is still queued, so replies arrive in order (readiness review).
- Once Meta accepted a message, its id is kept on the job when recording it fails, so the next attempt only records it and never sends again (readiness review).
- Every 5 minutes `platform.outbound-sweep` fails messages that waited over 10 minutes without a job ("We could not confirm that this was sent"). They are never re-sent by the sweep: the customer may have them already.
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

## Slice 3: private notes and @mentions

### What it adds

- **Shared:** `createNoteRequestSchema` (body 1 to 4,000 characters after trimming; up to 20 mentioned membership ids, duplicates removed), `noteSchema`, `noteListResponseSchema`. App events `note.created` and `notification.created`. Realtime events `note.created` (to the conversation's audience) and `notification.created` (to the mentioned member only).
- **Database:** migration 0020 adds two tables. Both have RLS (USING and WITH CHECK), FORCE RLS, an index that starts with `tenant_id`, and a seed row in the isolation suite.
  - `notes`: conversation (cascade), author membership, body, `mentions uuid[]`.
  - `notifications`: membership, type (`mention`), `data jsonb`, `read_at`. M1-29 builds the notification centre on this table.

#### API

| Route | Permission | Behaviour |
|---|---|---|
| `GET /v1/conversations/:id/notes` | any member who can see the conversation | The newest 500 notes, oldest first, with author and mentioned names. A member who left shows as "Former member". 404 when the viewer cannot see the conversation |
| `POST /v1/conversations/:id/notes` | `inbox.reply` | Stores the note and one `mention` notification per mentioned member in one transaction, then publishes `note.created` and `notification.created`. Answers 201. 422 when a mention is not a current member, or is a member who cannot see this conversation (an agent without "see all" who is not assigned). Mentioning yourself is allowed and sends no notification. Nothing is sent to the customer |

The notification's `data` holds the conversation, the note, the author and a 140-character excerpt, so M1-29 can show it without another read.

#### Web

- The thread merges messages and notes by time. A note is a tint-amber card with a "Note" pill, the author and time, and `@Name` mentions in bold. Its accessible name is "Note by {name}". While older messages are still unloaded, notes older than the oldest loaded message stay hidden, so they never appear out of order.
- The composer has a **Reply / Note** switch (Astryx `SegmentedControl`). In Note mode:
  - the frame turns tint-amber and says "Only your team sees notes";
  - attachments are hidden;
  - typing `@` opens a picker of the workspace's members (Astryx typeahead trigger) that inserts an `@Name` token;
  - Enter saves the note. Only mentions whose token is still in the text are sent.
- A `note.created` event refetches only that conversation's notes.

### Decisions

- **Notes are a separate table, not a message direction.** Every message path (send, retry, status, preview, unread) then stays customer-facing by construction, and a note can never reach Meta.
- **The server checks who may be mentioned.** It answers 422 rather than quietly dropping the mention, so the author knows the teammate was not told.
- **`notification.created` goes to the member's own room**, never to the workspace, so other members cannot see whom a note mentioned before they open it.

### Acceptance criteria and tests (slice 3)

| Criterion | Test |
|---|---|
| Notes are stored and shown in the thread, never sent | API: `notes.int.test.ts` (create and list, nothing in `messages`, no outbound job). Web: `thread.browser.test.tsx` "AC: notes show as amber Note cards…", "AC: Note mode saves a note… and never sends to the customer". Sandbox: a note with an @mention saved, 0 outbound messages, 0 sends at the fake Meta |
| @mention notifies the mentioned member | API: `notes.int.test.ts` (a notification row for each mentioned member, none for the author; 422 for a non-member and for a member who cannot see the conversation); `realtime.int.test.ts` "notification.created reaches only that member". Web: "a mention removed from the text before saving is not sent", "shows why a note was refused…". Sandbox: the notification row for Asha holds the author and excerpt |
| Live for the team | API: `realtime.int.test.ts` "relays note.created…". Web: `bind.test.ts` "refetches only that conversation's notes…", `thread.browser.test.tsx` "AC (live): a note.created event…". Sandbox: a second browser (Asha) showed the note within a few milliseconds of saving |
| Permissions and isolation | API: 403 without `inbox.reply`, 404 for a conversation the agent cannot see; isolation suite fixtures for GET and POST `…/notes`; DB isolation seeds for `notes` and `notifications` |
| Accessibility | `e2e/app.spec.ts` "the composer in Note mode, with the @mention menu open, is axe clean" (light and dark), and the axe sweep of the open thread, which now has a note card |

## Slice 4: saved replies

### What it adds

- **Shared:** `createSavedReplyRequestSchema` and `updateSavedReplyRequestSchema`.
  - The shortcut is trimmed, loses a leading "/", and is lower-cased. It is 1 to 32 letters, digits, "-" or "_", and starts with a letter or digit.
  - The text is 1 to 4,096 characters, and only `{{contact.first_name}}` and `{{agent.name}}` are accepted as variables. Spaces inside the braces are allowed.
  - Scope is `shared` or `personal`, set at creation and never changed.
  - `savedReplySchema` carries `canEdit` for the viewer.
  - `fillSavedReply(body, { contactName, agentName })` fills the variables.
- **Database:** migration 0021 adds `canned_responses` (requirements §11.3): `owner_membership_id` (null means shared), `shortcut`, `body`. The unique key is (tenant, owner, shortcut) with `NULLS NOT DISTINCT`, so a shortcut is unique within its scope. The table has RLS (USING and WITH CHECK), FORCE RLS, an index that starts with `tenant_id`, and a seed row in the isolation suite.

#### API (`apps/api/src/modules/saved-replies`)

| Route | Permission | Behaviour |
|---|---|---|
| `GET /v1/canned-responses` | any member | The shared replies and the viewer's own, by shortcut. Nobody else's personal replies |
| `POST /v1/canned-responses` | `saved_replies.manage_own`; a shared reply also needs `saved_replies.manage_shared` | 201. 409 `CONFLICT` with the shortcut field when the shortcut is taken in that scope; 422 for invalid input |
| `PATCH /v1/canned-responses/:id` | as above, by the reply's scope | Changes the shortcut or text. Another member's personal reply answers 404, for the owner too |
| `DELETE /v1/canned-responses/:id` | as above | 204; 404 as above |

#### Web

- **Settings › Saved replies** lists the shared replies and your own: the shortcut, whether it is shared or yours, and the text.
  - Edit and Delete appear only where the API's `canEdit` allows.
  - "New saved reply" (the view's ink CTA) opens a dialog with the shortcut, the text (its help names the two variables) and, for members who may share, who can use it.
  - A taken shortcut shows its reason under the field.
  - Delete asks first, like removing a member.
  - The empty, loading and error states are designed.
- **In the composer (Reply mode only):**
  - "/" opens a picker that searches the shortcut and the text. Each row shows the scope and a one-line preview.
  - From the `sm` breakpoint up, the first three replies show as chips while the box is empty. On a phone the row would cover the placeholder, so it is hidden there; "/" works on every screen.
  - Picking a reply puts its text in the box with the variables filled in, for the agent to check before sending.

### Decisions

- **Variables are filled in the browser, when the reply is inserted.** The agent sees exactly what will be sent and can edit it. The server stores the text as typed. A value that is not known stays as `{{variable}}`, so the agent notices it rather than sending "Hi ,". A contact with no profile name is stored under its phone number, and that does not count as a first name either.
- **An unknown variable is refused when the reply is saved** (422 that names the two variables), so a typo such as `{{contact.name}}` cannot reach a customer.
- **The owner cannot see members' personal replies.** "Personal" means personal. Admins manage only the shared ones.
- **The scope never changes.** Sharing a personal reply means creating a shared one, so a reply never becomes visible to the team without someone deciding to share it.
- **Fixed while building it:** the `@` mention picker used a prop name that does not exist (`emptyContent`). Its "No teammate with that name" text now shows (`emptySearchText`), and names with spaces narrow as you type (`hasMultiWordQuery`).

### Acceptance criteria and tests (slice 4)

| Criterion | Test |
|---|---|
| Saved replies CRUD, shared and personal | API: `saved-replies.int.test.ts` "AC: shared replies reach everyone; a personal reply only its owner", "AC: shared replies need manage_shared…", "another member's personal reply does not exist for you (404)…", "a shortcut is unique within its scope…", "validates input with 422…". Web: `savedReplies.browser.test.tsx` (9 tests: list and permissions, create shared and personal, form checks, 409 under the field, edit and delete, empty, error and viewer states). Sandbox: an owner and an agent created, listed and edited replies; a duplicate showed its reason; the owner did not see the agent's personal reply |
| `/` and chips in the composer, with variables | Shared: `saved-replies.test.ts` (normalising, validation, `fillSavedReply`, including a phone number used as a name). Web: `thread.browser.test.tsx` "AC: '/' opens the saved replies…", "finds a saved reply by words in its text…", "says so when no saved reply matches", "AC: the first three show as chips…", "on a phone the chips stay hidden…", "leaves a variable as typed…", "Note mode has no saved replies…". Sandbox: "/than" then Enter filled "Hi Kavya, … Asha Agent", and the fake Meta received that text |
| Permissions and isolation | Every route declares `@RequirePermission`. The isolation suite has fixtures for PATCH and DELETE `/v1/canned-responses/:id`, and the list in tenant B never returns A's ids. DB isolation seed for `canned_responses` |
| Accessibility | `e2e/app.spec.ts` "the '/' saved-reply picker and the saved-reply dialog are axe clean" (light and dark), and the sweep of `/settings/saved-replies` at 375 and 1280 px |
