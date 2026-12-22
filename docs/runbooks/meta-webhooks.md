# Meta webhooks: hosting, checks and replay

Written in M1-15 (webhook ingress). Covers how Meta reaches the API, how to test it on your machine, and what to do with stored events. Event replay from a screen arrives with Admin lite (M1-30).

## How a delivery flows

1. Meta sends `POST /webhooks/meta` with `X-Hub-Signature-256`.
2. The API checks the HMAC-SHA256 of the raw body with `META_APP_SECRET`. If the header is missing or wrong, it answers `401` and stores nothing.
3. It finds the workspace through `channel_routes` (the WhatsApp `phone_number_id` and WABA id, or the Page or Instagram account id).
4. It stores one row in `webhook_events` (`tenant_id` is null when no route matches), queues `meta.event` on the `meta` queue (job id = event id, 5 attempts) and answers `200`.
5. If storing or queueing fails, it answers `500` and Meta retries. Processing in the worker is idempotent.

`GET /webhooks/meta` is Meta's subscription check: it answers `hub.challenge` when `hub.verify_token` equals `META_VERIFY_TOKEN`, and `403` otherwise.

## Deploy notes

- **Separate host.** In production, `hooks.yourdomain.com` (the `HOOKS_URL`) is served by the edge Caddy and forwards **only** `/webhooks/*` to the API. Everything else on that host returns `404`:

  ```caddy
  hooks.yourdomain.com {
  	handle /webhooks/* {
  		reverse_proxy api:3000
  	}
  	handle {
  		respond 404
  	}
  }
  ```

- **The API host serves the same path.** `https://api.yourdomain.com/webhooks/meta` also works; local tunnels use it.
- **No per-IP rate limit** on `/webhooks/*`. Meta sends from many addresses at high volume; the signature check is the gate.
- **Request logs** show the path without the query string (the verify token travels in it). The `X-Hub-Signature-256` header is redacted. Payloads are never logged.
- **Retention:** raw deliveries hold customers' messages, so the worker deletes them 30 days after they arrived (`platform.retention`, daily at 01:47 UTC, through the database function `app_delete_old_webhook_events`). The messages themselves stay in the inbox as long as the plan allows. The table is partitioned by month; the worker keeps 3 months of partitions ready (`platform.audit-partitions`, daily).
- **Nothing waits forever:** every 5 minutes `platform.webhooks-sweep` queues stored deliveries that were not processed within 5 minutes (their job was lost, for example when Valkey was away). One that failed all its attempts is tried again every 30 minutes for a day. After that it needs a replay.
- **Several workspaces in one delivery:** Meta can put messages for two businesses into one delivery. The API stores it without a workspace; the worker gives each workspace its own messages.

## Web app: Content Security Policy for Embedded Signup (M1-16)

Settings › Channels loads the Facebook JS SDK and opens Meta's Embedded Signup popup. The web app's CSP (`infra/docker/csp/web.caddy`, M1-33) allows what they need:

- `script-src https://connect.facebook.net`
- `frame-src https://*.facebook.com`
- `connect-src https://*.facebook.com` (the SDK's own calls)

If Meta changes the SDK, the popup stops opening and the browser console names the blocked address. Add it to that file; the browser tests read the same file.

`X-Frame-Options DENY` only stops other sites from framing our app; it does not affect the SDK's iframes or the popup. The SDK loads only for Owners and Admins with a confirmed email, and only on Settings › Channels.

## Testing on your machine

1. `pnpm dev` (the API listens on `API_URL`, by default port 3000).
2. Start a tunnel to port 3000, for example `cloudflared tunnel --url http://localhost:3000`.
3. In the Meta app dashboard › WhatsApp › Configuration, set the callback URL to `https://<tunnel>/webhooks/meta` and the verify token to your local `META_VERIFY_TOKEN`. Click **Verify and save**.
4. Set `META_APP_SECRET` in your `.env` to the app's real secret (App settings › Basic), then restart `pnpm dev`. Without it, every delivery is refused with `401`.
5. Subscribe to the `messages` field and send a test message to your test number. You will see a row in `webhook_events`.

## Finding unrouted events

Admin › Webhooks, filter **Only unrouted**: deliveries that belong to no workspace. They usually mean a number or Page was connected outside Setubandh AI, or a channel was removed while Meta still sends to us. After the workspace connects the channel, replay the event: it is routed again.

## Replaying events after an outage

Processing is idempotent, so a replay is safe: messages that are already in the inbox are not stored twice.

1. Admin › Webhooks: filter by tenant or by phone number, Page or account id, open an event to check it, and choose **Replay** (super admins only). Give a reason; it goes into the platform audit log. The app replays one event at a time. For a longer outage a time range of up to 500 events goes through the API: `POST /admin/webhook-events/replay` with `{ from, to, tenantId?, reason }`.
2. Watch the event's status change to processed, and check the workspace's inbox with them.

Only deliveries of the last 30 days can be replayed. Deliveries Meta could not hand over are not in the table and cannot be fetched again.
