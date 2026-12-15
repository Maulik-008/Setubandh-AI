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
- **Retention:** `webhook_events` is partitioned by month. The worker keeps 3 months of partitions ready (`platform.audit-partitions`, daily). The 30-day retention, which drops old partitions, comes with M1-34.

## Web app: Content Security Policy for Embedded Signup (M1-16)

Settings › Channels loads the Facebook JS SDK and opens Meta's Embedded Signup popup. The web app sends no CSP header yet (the static container sets only `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options`). When a CSP is added (security pass, M1-33), it must allow:

- `script-src https://connect.facebook.net`
- `frame-src https://*.facebook.com`
- `connect-src https://*.facebook.com` (the SDK's own calls)

`X-Frame-Options DENY` only stops other sites from framing our app; it does not affect the SDK's iframes or the popup. The SDK loads only for Owners and Admins with a confirmed email, and only on Settings › Channels.

## Testing on your machine

1. `pnpm dev` (the API listens on `API_URL`, by default port 3000).
2. Start a tunnel to port 3000, for example `cloudflared tunnel --url http://localhost:3000`.
3. In the Meta app dashboard › WhatsApp › Configuration, set the callback URL to `https://<tunnel>/webhooks/meta` and the verify token to your local `META_VERIFY_TOKEN`. Click **Verify and save**.
4. Set `META_APP_SECRET` in your `.env` to the app's real secret (App settings › Basic), then restart `pnpm dev`. Without it, every delivery is refused with `401`.
5. Subscribe to the `messages` field and send a test message to your test number. You will see a row in `webhook_events`.

## Finding unrouted events

Until Admin lite (M1-30) lists them, query them as `orbit_admin`:

```sql
SELECT id, created_at, external_ids, error
FROM webhook_events
WHERE tenant_id IS NULL
ORDER BY created_at DESC
LIMIT 50;
```

They usually mean a number or Page was connected outside Setubandh AI, or a channel was removed while Meta still sends to us.

## Replaying an event by hand

Events are processed idempotently, so a replay is safe. Until the replay button exists (M1-30), clear `processed_at` and re-queue the job:

```sql
UPDATE webhook_events SET processed_at = NULL, error = NULL WHERE id = '<event id>';
```

Then add a job with the same id from a Node shell:

```js
import { Queue } from 'bullmq';
const queue = new Queue('meta', { connection: { url: process.env.REDIS_URL } });
await queue.add('meta.event', { webhookEventId: '<event id>' }, { jobId: '<event id>-replay-1' });
await queue.close();
```

Use a new job id for each replay; BullMQ keeps finished jobs for a day and skips an id it already has.
