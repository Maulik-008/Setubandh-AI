# Sandbox: run the whole app with no Meta account or real keys

`pnpm sandbox` starts everything on its own ports, next to (not instead of) `pnpm dev`:

| Piece | URL |
|---|---|
| Web app | http://localhost:5273 |
| API (+ OpenAPI at `/v1/docs`) | http://localhost:3100 |
| **WhatsApp simulator** (fake Meta) | http://localhost:4100 |
| Emails (Mailpit) | http://localhost:58025 |

It signs up a verified demo Owner through the real API: **owner@sandbox.test / Sandbox-Owner-2026!**

Needs Docker and Node 26. It never reads or writes your `.env`: `scripts/sandbox.mjs` passes its own sandbox-only values. Postgres, Valkey, S3 and Mailpit run as the compose project `setubandh-sandbox`, with their own volumes. App processes log to the terminal; Ctrl+C stops them.

| Command | What |
|---|---|
| `pnpm sandbox` | Start services, migrate, start fake Meta + api + worker + web, create the demo Owner |
| `pnpm sandbox:down` | Stop the sandbox services (data kept) |
| `pnpm sandbox:reset` | Delete all sandbox data (database, queues, files, fake Meta state in `.sandbox/`) |

## What the fake Meta does (`packages/meta-sandbox`)

The app talks to it through the same config it uses for Meta: `META_GRAPH_BASE_URL` (Graph API) and `META_SDK_URL` (Facebook JS SDK). No app code knows it is a sandbox.

- **Embedded Signup.** The fake SDK opens a popup labelled "Sandbox, not Meta": connect a number, finish without a number, or cancel. Then the real API runs the real onboarding calls (code exchange, register, subscribe, number details, templates) against the fake Graph API.
- **Simulator** (http://localhost:4100). You play the customer. You can send text, an image, a voice note, a document, a location, a reaction or an unsupported type. Each one reaches `POST /webhooks/meta` as a webhook signed with the sandbox app secret.
- **Business replies.** Sends from the app appear in the simulator. Sandbox reports `sent` and then `delivered`. **Customer reads replies** reports `read`.
- **Failures.** You can make the next send fail with 131047 (window closed), 131026, 131048, 131056 or 190 (token expired). You can also change the number's quality (sends `phone_number_quality_update`), or **redeliver** the last message with the same id (to test duplicate webhooks).
- **Media.** Inbound media is served the way Meta serves it: `GET /{media-id}` returns a URL, and that URL needs the access token.

## Safety

- The fake Meta URLs are refused when `NODE_ENV=production`: `packages/env` stops the boot, naming `META_GRAPH_BASE_URL` and `META_SDK_URL`.
- The web app accepts Embedded Signup messages only from Facebook's origins, or from the sandbox's own origin when the API's `sdkUrl` points at the sandbox.

## Checking a change in a real browser

With the sandbox running, drive it with Playwright (`playwright-cli` skill, or a script). The flows checked when the sandbox was built:

- Sign in, open Settings › Channels, click Connect WhatsApp, then "Connect number" in the popup. The number card shows its name, quality and limit.
- Send a message in the simulator. A `webhook_events` row appears with the workspace's `tenant_id`.

`packages/meta-sandbox/test` checks the sandbox against the production Meta code: onboarding functions, `WhatsAppSender` and `parseWhatsAppWebhook`.
