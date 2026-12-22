# Sandbox: run the whole app with no Meta account or real keys

`pnpm sandbox` starts everything on its own ports, next to (not instead of) `pnpm dev`:

| Piece | URL |
|---|---|
| Web app | http://localhost:5273 |
| Admin lite (M1-30) | http://localhost:5274 |
| API (+ OpenAPI at `/v1/docs`) | http://localhost:3100 |
| **Customer simulator** (fake Meta) | http://localhost:4100 |
| Emails (Mailpit) | http://localhost:58025 |

It signs up a verified demo Owner through the real API: **owner@sandbox.test / Sandbox-Owner-2026!**

It also creates a platform admin for Admin lite: **admin@sandbox.test / Sandbox-Admin-2026!** Admin sign-in always needs a 6-digit code. `pnpm sandbox:admin-code` prints the current one, or add the fixed TOTP secret `KRSXG5CTMVRXEZLUKNSXG5CTMVRXEZLU` to an authenticator app. A code works once, so wait for the next one before signing in again. The seed refuses outside the sandbox (production, or a non-loopback Graph URL). For a real admin, use `pnpm admin:create`.

Needs Docker and Node 26. It never reads or writes your `.env`: `scripts/sandbox.mjs` passes its own sandbox-only values. Postgres, Valkey, S3 and Mailpit run as the compose project `setubandh-sandbox`, with their own volumes. App processes log to the terminal; Ctrl+C stops them.

| Command | What |
|---|---|
| `pnpm sandbox` | Start services, migrate, start fake Meta + api + worker + web, create the demo Owner |
| `pnpm sandbox:down` | Stop the sandbox services (data kept) |
| `pnpm sandbox:admin-code` | Print the sandbox admin's current 6-digit code |
| `pnpm sandbox:reset` | Delete all sandbox data (database, queues, files, fake Meta state in `.sandbox/`) |

## What the fake Meta does (`packages/meta-sandbox`)

The app talks to it through the same config it uses for Meta: `META_GRAPH_BASE_URL` (Graph API) and `META_SDK_URL` (Facebook JS SDK). No app code knows it is a sandbox.

- **Embedded Signup.** The fake SDK opens a popup labelled "Sandbox, not Meta": connect a number, finish without a number, or cancel. Then the real API runs the real onboarding calls (code exchange, register, subscribe, number details, templates) against the fake Graph API.
- **Simulator** (http://localhost:4100). You play the customer. You can send text, an image, a voice note, a document, a location, a reaction (to the business's last reply, or else to the last message) or an unsupported type. Each one reaches `POST /webhooks/meta` as a webhook signed with the sandbox app secret.
- **Business replies.** Sends from the app appear in the simulator. Sandbox reports `sent` and then `delivered`. **Customer reads replies** reports `read`.
- **Failures.** You can make the next send fail with 131047 (window closed), 131026, 131048, 131056 or 190 (token expired). You can also change the number's quality (sends `phone_number_quality_update`), or **redeliver** the last message with the same id (to test duplicate webhooks).
- **Template review** (M1-22). `POST http://localhost:4100/api/template-status` with `{"name":"festive_offer","status":"APPROVED"}` (or `REJECTED`, `PAUSED`) sends a `message_template_status_update` webhook for each connected WhatsApp account; the worker updates the template and then syncs the full list.
- **Media.** Inbound media is served the way Meta serves it: `GET /{media-id}` returns a URL, and that URL needs the access token.

## Safety

- The fake Meta URLs are refused when `NODE_ENV=production`: `packages/env` stops the boot, naming `META_GRAPH_BASE_URL` and `META_SDK_URL`.
- The web app accepts Embedded Signup messages only from Facebook's origins, or from the sandbox's own origin when the API's `sdkUrl` points at the sandbox.

## Checking a change in a real browser

With the sandbox running, drive it with Playwright (`playwright-cli` skill, or a script). The flows checked when the sandbox was built:

- Sign in, open Settings › Channels, click Connect WhatsApp, then "Connect number" in the popup. The number's row shows its name and status; **Details** opens its quality and limit.
- Send a message in the simulator. A `webhook_events` row appears with the workspace's `tenant_id`.
- (M1-18) Send text, an image, a voice note and a document, then **Redeliver last message**. The worker stores one contact, one open conversation and one message each (the redelivery adds nothing). Each attachment turns `ready` within seconds, and `GET /v1/attachments/:id` returns a signed URL that plays or shows the file. A reaction updates the conversation preview ("Reacted 👍") without adding to the unread count.
- (M1-22) Set a conversation's `window_expires_at` in the past: the thread shows "Window closed", the reply box gives way to the template picker, and a template with variables reaches the simulator. A customer message brings the reply box back.
- (M1-23) Sign in as `owner@sandbox.test` and `asha.agent@sandbox.test` in two browsers and open the same conversation: each sees "… is viewing" and "… is typing…". Assign, resolve, then send a customer message from the simulator: the conversation reopens with its assignee and the thread shows each system event.
- (M1-24) Settings › Channels › *Connect Facebook and Instagram* opens the fake Facebook Login. Allow access and the picker lists two Pages: *Sandbox Boutique* with Instagram `@sandbox.boutique`, and *Sandbox Café* with no Instagram account, which shows the fix-it steps. Connect both Boutique assets: two channel rows appear, and the fake Meta records the Page's subscribed fields (`GET /api/state`, `pages[].subscribedFields`).
- (M1-25) Once a Page is connected, the simulator lists *Messenger · Sandbox Boutique* and *Instagram · @sandbox.boutique* under **Business accounts**. Send text, an image, a voice note or a file on Messenger, or a story reply, story mention or shared post on Instagram: the contact is named from the profile lookup and the thread shows each type. **Reply from Meta's inbox** sends an echo with no app id, so the app shows it as "Sent outside Setubandh AI". Replies from the app reach the simulator. Messenger reports Delivered, and **Customer reads replies** marks them Read on both. Instagram refuses files, and the simulator's fail list adds codes 10 and 551.
- (M1-26) **Revoke the app's token** on a business account breaks it the way Meta would. The next reply fails, the channel shows *Needs attention* in Settings › Channels, and Owners and Admins get a notification and an email (Mailpit). **Reconnect** under the row runs the fake Facebook window again and revives the same channel, keeping its conversations. **Disconnect** (in the row's menu) stops the channel: its threads stay readable, but the composer is replaced by a notice.
- (M1-27) Open a conversation: at 1536 px and wider the **contact panel** sits on the right; on a narrower screen the panel button next to the assignee opens it as a drawer. Rename the contact or add a tag, and every open tab updates the header, the list row and the panel.
- (M1-28) **Home** shows today's numbers, refreshed by the worker every 5 minutes, and the customers waiting longest for a reply, with amber and coral wait pills. It also shows each channel's health. A new workspace sees the setup checklist and the first-channel state.
- (M1-29) The **bell** shows the unread count. Assign a conversation to a teammate, or send a customer message into an unassigned conversation, and the teammate's bell updates live (with a short chime for new conversations and messages in their conversations). Settings › Profile › Notifications switches each event per channel. Browser push works on `localhost`: the sandbox keeps its VAPID pair in `.sandbox/vapid.json`, made on first start (restart a sandbox started before M1-29 to get one). Turn it on, close the tab, and an assignment shows a system notification; the browser delivers it through its own push service (FCM for Chrome), so the machine needs internet access.
- (M1-30) Sign in to **Admin lite**. Tenants lists *Demo Boutique* with its members, channels and messages from the last 7 days. **Suspend** it with a reason: the web app's composer gives way to a notice, a send answers 403, and simulator messages still arrive. **Unsuspend** restores the previous status. Webhooks lists every stored Meta event with its payload, and **Replay** runs them again without duplicating messages. Channel health lists flagged channels across tenants, and the Audit log shows each action with its reason.
- (M1-31) Beta limits: a workspace gets 5 members (pending invitations count), 1 WhatsApp number, 2 Pages and 2 Instagram accounts. Settings › Members shows the seats used. In Admin lite, the **Limits** section on a tenant's Overview tab shows plan, override and the value that applies; **Edit limits** sets an override with a reason. **Signup** switches between open and invite-code signup and creates codes (shown once). A fresh sandbox starts with signup open so you can sign up; once an admin picks a mode, the sandbox keeps it.
- (M1-32) Legal pages: signup asks you to accept the Terms, Privacy Policy and Acceptable Use Policy (links under every auth screen and in the account menu). `/data-deletion` explains Meta data deletion; to try the callback, post a `signed_request` signed with the sandbox's `META_APP_SECRET` to `http://localhost:3100/webhooks/meta/data-deletion` and open the `url` it returns. Exports and deletion are scripts: `pnpm admin:export-workspace --tenant <id> --admin admin@sandbox.test --reason "<why>"` and `pnpm admin:delete-workspace --tenant <id> --confirm <slug> --admin admin@sandbox.test --reason "<why>"` (the deletion cannot be undone). Messages older than 12 months are trimmed every night at 01:47 UTC.

The inbox screens arrive with M1-20 and M1-21. Until then, check the results in the database: `docker exec setubandh-sandbox-postgres-1 psql -U orbit_admin -d setubandh` (sandbox-only credentials).

`packages/meta-sandbox/test` checks the sandbox against the production Meta code: onboarding functions, `WhatsAppSender` and `parseWhatsAppWebhook`.
