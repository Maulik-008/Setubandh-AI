# M1-18: Inbound pipeline

Ticket: M1-18
Status: done (2026-12-19)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §9, week 4](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- §10.4: idempotency, ordering, statuses that arrive before their message
- §11.3: `contacts`, `contact_identities`, `conversations`, `messages`, `attachments`, and the `message_external_ids` dedup table
- §11.5: indexes
- Appendix A: `messages.content`
- §5.3: a suspended workspace still stores inbound messages
- Rules 1, 6 and 7

## Problem Statement

M1-15 stores every Meta delivery, and M1-17 can read it. But no customer message reaches a conversation yet. A delivery must become one contact, one open conversation and one message, exactly once. That holds even when Meta delivers it twice, sends a status before the message it refers to, or the worker crashes halfway through. Media must be copied out of Meta before Meta's links expire.

## Solution

The `meta.event` processor in the worker replaces its M1-15 stub:

1. **Load the event.** Load the `webhook_events` row. Skip it if it is already processed. If it has no workspace, look up who owns its assets now: none marks it `unrouted`; one is recorded on the event; several each process it in their own transaction, where RLS shows them only their own channels (readiness review). The last one marks the event processed, so a failure runs all of them again and stored messages count as duplicates.
2. **Parse.** Run `parseWhatsAppWebhook` (M1-17) over the payload.
3. **Apply.** In one `withTenant` transaction for the event's workspace:
   - **Message:** resolve the channel from `phoneNumberId`, find or create the contact and its identity, find or create the open conversation, and insert the message once.
   - **Status:** update the message the status refers to.
4. **Mark processed.** Mark the event processed in the same unit of work, then publish `message.received` for each new message, for realtime (M1-19) and the AI (MVP 2).
5. **Media.** Every new media message also queues `media.download`. The worker fetches the file through the Graph API with the channel token, saves it under `tenants/{tenantId}/attachments/{attachmentId}`, and marks the attachment ready. `GET /v1/attachments/:id` returns a short-lived signed URL.

## Decisions

**Tables** (all tenant scope: `tenant_id`, RLS with USING + WITH CHECK, FORCE, indexes start with `tenant_id`):

- **`contacts`:** id, name, phone_e164, email, avatar_url, custom_fields jsonb, tags text[], blocked, deleted_at, timestamps.
  - A new WhatsApp contact gets `name` = the profile name (or the number) and `phone_e164` = `+` plus `wa_id`.
  - Index on `(tenant_id, phone_e164)`.
- **`contact_identities`:** id, contact_id, channel_type, channel_id, external_id (`wa_id`), profile jsonb, timestamps.
  - Unique on `(tenant_id, channel_id, external_id)`.
  - The stored profile name is updated when WhatsApp sends a new one. A name an agent edited on the contact is not overwritten.
- **`conversations`:** id, channel_id, contact_id, status (`open`, `pending`, `snoozed`, `resolved`), mode (`ai`, `assist`, `human`; default `human`), assignee_membership_id, source (`dm`), last_inbound_at, last_outbound_at, last_activity_at, window_expires_at, last_message_preview, unread_count, summary, resolved_at, timestamps.
  - **At most one unresolved conversation per contact and channel:** a partial unique index on `(tenant_id, channel_id, contact_id) WHERE status <> 'resolved'`.
  - A message for a contact whose only conversation is resolved opens a new conversation (requirements §7.4: resolved conversations reopen as new ones).
    **Changed by M1-23:** a new customer message now reopens the latest resolved conversation, with a "reopened" system event (plan §4.4 and the M1-23 criterion). A reaction lands in it without reopening it. See `docs/specs/m1-23-assignment-status-presence/spec.md`.
  - Index on `(tenant_id, status, last_activity_at desc)` (§11.5). The assignee and mode indexes come with M1-23.
- **`messages`:** id, conversation_id, channel_id, direction (`in`, `out`), sender_type (`contact`, `agent`, `system`, `ai`, `automation`), sender_membership_id, ai_run_id, type, content jsonb (Appendix A plus M1-17's normalised content), external_id, status (`queued`, `sent`, `delivered`, `read`, `failed`), error_code, error_text, reply_to_external_id, sent_at (Meta's timestamp), created_at.
  - Partitioned by month on `created_at` (§11.1), with a hand-written migration, a default partition, and locked partitions, like `webhook_events`. The partition maintenance function also covers `messages`.
  - Primary key `(id, created_at)`. Index on `(tenant_id, conversation_id, sent_at)`.
  - Messages are ordered by `sent_at` (Meta's timestamp), not by arrival (§10.4).
- **`message_external_ids`:** tenant_id, channel_id, external_id, message_id, message_created_at.
  - Primary key `(tenant_id, channel_id, external_id)`.
  - The insert runs `ON CONFLICT DO NOTHING`. When nothing is inserted, the delivery is a duplicate and is a no-op (§10.4).
  - Status updates use it to find their message and its partition.
- **`attachments`:** id, message_id, message_created_at, kind, mime, size_bytes, storage_key, external_media_id, sha256, status (`pending`, `ready`, `failed`), error, timestamps.
  - No foreign key to the partitioned `messages` table (Postgres needs the partition key in it). Integrity comes from the insert running in the message's transaction.

**Concurrency.** Two deliveries for the same customer can be processed at once. The transaction takes `pg_advisory_xact_lock` on (channel, wa_id) before it looks up the identity and the conversation. So one contact and one open conversation are created, never two. The unique indexes stay as the safety net.

**Conversation updates** for a new inbound message:
- `last_inbound_at` and `last_activity_at` move to the message time, unless that is older than the current value (out-of-order delivery).
- `window_expires_at` = message time + 24 h.
- `last_message_preview` is a short plain text: the text, the caption, "Photo", "Voice message", "Document: name", "Location", "Reacted 👍" and so on. At most 120 characters.
- `unread_count` + 1.
- Reactions update the preview but not `unread_count`.
- Unsupported types are stored and shown as "Message type not supported, open WhatsApp".

**Statuses.** A status updates its message only forward: queued → sent → delivered → read. `failed` is recorded from any earlier state and stores Meta's mapped code and text.
- If the message is not found, the job throws a retryable error. BullMQ retries it with the queue's existing 5 attempts and exponential backoff. Everything in the job is idempotent, so retrying the whole event is safe.
- After the last attempt, the event is marked processed with `error = 'status_target_missing'`, for example a status for a message sent from another tool.

**Suspended workspaces.** The processor does not look at `tenants.status`. Inbound is always stored (§5.3). Sending stays blocked elsewhere.

**Events.** After commit, the worker publishes `message.received { tenantId, conversationId, messageId }` on the Valkey channel `app-events`, as JSON. M1-19 subscribes and fans it out over Socket.IO. Nothing in this ticket consumes it.

**Media download** (`media` queue, job `media.download { tenantId, attachmentId }`; 5 attempts, backoff):
1. Read the attachment and its channel credentials (the sealed box moves from the API to `packages/channels`, so the worker can open it).
2. Look up the media in Graph (`GET /{media-id}`), then download the URL with the token.
3. Check the size (at most 25 MB), and the sha256 when Meta sent one.
4. Put the object in S3 and mark the attachment `ready`, with its size and storage key.
5. After the last attempt the attachment is marked `failed`. The thread (M1-21) shows "Media could not be downloaded".

**Read API.** `GET /v1/attachments/:id` is open to any member of the workspace (`@RequirePermission()`), then checks that the member may see the attachment's conversation: `inbox.view_all`, or it is assigned to them, or it is unassigned and they have `inbox.view_unassigned` (requirements §6.2). Otherwise it answers 404, like an id from another workspace. It answers `{ url, mime, kind, filename, sizeBytes }` with a 5-minute signed URL when the attachment is ready, and `409 MEDIA_NOT_READY` otherwise. Images, audio and video in a short allowlist are served inline; any other type (SVG, HTML, PDF) is served as a download. Its path id is added to the cross-tenant isolation fixtures. The conversations and messages list endpoints come with M1-20 and M1-21.

**Migrations.** 0013 inbox tables (drizzle-kit), 0014 partitioned `messages` (hand-written), 0015 RLS for the inbox tables, 0016 the `status_target_missing` webhook error, 0017 the stale-attachment function and its partial index.

**Stuck media.** Media jobs and events go out after the commit. If queueing a media job fails at that moment, the attachment would stay `pending`. The worker's `platform.media-sweep` job (every 15 minutes) lists attachments still `pending` after 10 minutes through `app_stale_pending_attachments` (migration 0017; SECURITY DEFINER, ids only, at most 1,000) and queues them again. A job that is still waiting or running is left alone; a finished one is replaced. A lost `message.received` event is not replayed: realtime clients refetch on reconnect (M1-19).

**Logs.** Event id, workspace id and counts only. Never phone numbers, names, message text or media URLs (rule 7).

**Not in this ticket:**
- Template status updates (M1-22).
- Quality, account updates and channel health (M1-26). These events are parsed and ignored here.
- Ambiguous routing (deliveries whose assets match more than one workspace) stayed `unrouted` until the readiness review; each workspace now gets its own part (`recovery.int.test.ts`).

## Tests

| AC | Test |
|---|---|
| The same webhook delivered twice creates one message | Worker integration test (real Postgres + Valkey): the same payload stored as two `webhook_events`, both processed → one contact, one conversation, one message, `unread_count = 1`. Plus: two different messages from one new customer processed concurrently → one contact and one conversation. |
| A status arriving before its message is applied once the message exists | The status event is processed first → the job fails with a retryable error and the event stays unprocessed. Then an outbound message row is created with that external id, the job runs again, and the status is applied. A status for a message that never exists is marked `status_target_missing` on the final attempt. |
| Voice notes and images play / show from object storage | `media.download` against the fake Graph (`@setubandh/meta-sandbox`) and real S3 (SeaweedFS): the attachment becomes `ready`, and the signed URL from `GET /v1/attachments/:id` returns the same bytes and content type. Checked by hand in the sandbox. |
| A suspended tenant still stores inbound messages | The workspace is set to `suspended`, an inbound event is processed → the message is stored. |

Also: the isolation suite covers the new tables (seed rows, partitions closed). Unit tests cover the preview text and the status ordering.
