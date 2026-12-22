# M1-15: Webhook ingress

Ticket: M1-15
Status: ready-for-agent (plan approved 2026-12-01)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §9, week 3](../../plan/01-mvp-1-unified-inbox.md)
Requirements: §10.4 (webhook processing), §11 (`webhook_events`, `channel_routes`), §4.4 domains (`hooks.yourdomain.com`), rule 6 (handlers only verify, store and enqueue).

**Agreed handling (2026-12-01):** acceptance criteria that need things not built yet (the Admin lite screen, a staging server, the real Meta app) are automated now, and verified for real later. Their plan boxes stay unticked until then.

## Problem Statement

Meta delivers every customer message, status update and account event to one URL. If that URL is slow, Meta retries and eventually disables the subscription. If it accepts forged requests, anyone can inject messages into a business's inbox. And if an event cannot be matched to a workspace, it must not be lost or shown to the wrong workspace.

## Solution

A small, fast endpoint for Meta's webhooks:
- **Verify:** check Meta's signature on the exact bytes received.
- **Store:** keep the raw event.
- **Enqueue:** queue it for the worker.
- **Answer:** return 200.

All interpretation happens later, in the worker: the inbound pipeline (M1-18) and the WhatsApp adapter (M1-17).

## Decisions

**Endpoint** (in the API process, `@Public`, outside `/v1`):
- `GET /webhooks/meta`: Meta's verification. If `hub.mode=subscribe` and `hub.verify_token` equals `META_VERIFY_TOKEN` (compared in constant time), answer `hub.challenge` as plain text; otherwise `403`.
- `POST /webhooks/meta`:
  - **Signature first.** Read `X-Hub-Signature-256` and compute HMAC-SHA256 of the **raw request body** with `META_APP_SECRET`, compared in constant time. If it is missing or wrong, answer `401` and store nothing.
  - The raw body comes from Nest's `rawBody` option, so the bytes are the ones Meta signed. Body limit: 1 MB, as for the rest of the API.
  - **Route.** Collect the asset ids in the payload: WhatsApp `phone_number_id` (`entry[].changes[].value.metadata.phone_number_id`) and WABA id (`entry[].id`), Page id and Instagram account id (`entry[].id` for `object: page|instagram`). Look them up in `channel_routes` to find the workspace.
  - **Store** one row in `webhook_events`.
  - **Enqueue** `meta.event { webhookEventId }` on the `meta` queue: 5 attempts with exponential backoff; the job id is the event id, so the same event is never queued twice.
  - **Answer** `200` with an empty body.
  - If storing or enqueuing fails, answer `500`, so that Meta retries. Processing is idempotent (M1-18), so a retried delivery is safe.
- **Host.** `hooks.yourdomain.com` is set at the edge (Caddy): that host forwards only `/webhooks/*` to the API. The app also serves the path on the API host, which local tunnels use; this is recorded in the deploy notes.
- **Rate limits.** The endpoint is not per-IP rate-limited (Meta sends from many IPs at high volume). The signature check is the gate.

**Data** (platform scope; §11):
- **`webhook_events`:** id, source (`meta`), tenant_id (null when unknown), external_ids jsonb (the asset ids found), payload jsonb, signature_valid (always true: invalid requests are never stored), processed_at, error, created_at.
  - Partitioned by month on `created_at`, like the audit tables, with a `DEFAULT` partition.
  - Index on `(tenant_id, created_at)`, and a partial index on unprocessed rows.
  - The partition maintenance function is generalised from M1-12 to cover `webhook_events` too.
  - The 30-day retention came with the readiness review: the daily retention job deletes old rows through `app_delete_old_webhook_events` (migration 0031). Partitions stay.
- **`channel_routes`:** external_type (`wa_phone_number`, `wa_business_account`, `fb_page`, `ig_account`), external_id, tenant_id, channel_id.
  - Unique on `(external_type, external_id)`.
  - Platform scope: it is read before any workspace is known.
  - Rows are written by channel connects (M1-16, M1-24). This ticket creates the table.
- **Unknown assets.** An event whose asset ids match no route is stored with `tenant_id = null`, plus the ids it carried in `external_ids`, and is still enqueued. The worker marks it "unrouted". Admin lite (M1-30) lists these rows; until then, `webhook_events` can be queried for them.

**Worker:** a `meta` queue processor. For now it loads the event and marks it `processed_at`, with `error = 'unrouted'` for null tenants. M1-18 replaces the body with the real pipeline. It is idempotent: an event that is already processed is skipped.

**Logs:** the event id, object type and routing result only. Never the payload, phone numbers or message text (rule 7).

## Tests

| AC | Test |
|---|---|
| Invalid signature returns 401 and stores nothing | Integration test: a missing header, a wrong secret, and a valid signature over a changed body each get `401`, and `webhook_events` stays empty. A valid signature gets `200`, one row and one job. |
| p99 acknowledgement under 300 ms at 100 requests per second locally | Load test against the real API (listening on a port) with real Postgres and Valkey: 100 requests per second for 10 seconds of signed payloads, measured with `autocannon`. It asserts p99 under 300 ms and zero errors. It runs in the integration job, and the measured p99 is written to the test output. |
| Unknown asset ids are stored with `tenant_id = null` and visible in Admin lite | Integration test: a payload for an unrouted phone number is stored with `tenant_id` null and its `external_ids`; the worker marks it `unrouted`. The Admin lite screen that lists these rows is part of M1-30; this ticket provides the data and the test. |

Also covered:
- the verification handshake: right token returns the challenge, wrong token gets `403`;
- routing to the right workspace when a route exists;
- the same delivery twice gives two stored rows but idempotent processing;
- logs contain no payload;
- the route-declaration test (the endpoint is `@Public`).

## Out of scope

- Interpreting events (M1-17, M1-18).
- Admin lite screens (M1-30).
- Event replay (M1-30).
- Retention job (done in the readiness review, migration 0031).
- Webhooks from billing providers (later milestones).
