# M1-16: Connect WhatsApp (Embedded Signup)

Ticket: M1-16
Status: ready-for-agent (plan approved 2026-12-01)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §4.2, §9 week 3](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- §10.2 (tenant flow);
- §10.9 (token storage);
- §11 (`channels`, `channel_routes`, `wa_templates`);
- FR-CH-01;
- plan §4.2 beta limits (1 WhatsApp number per workspace).

Setup guide for the Meta side: [docs/guides/meta-dev-setup.md](../../guides/meta-dev-setup.md).

**Agreed handling (2026-12-01):** acceptance criteria that need things not built yet (the Admin lite screen, a staging server, the real Meta app) are automated now, and verified for real later. Their plan boxes stay unticked until then.

## Problem Statement

A business must connect its own WhatsApp number in a few clicks, without copying tokens or IDs. The credentials Meta returns are the keys to that business's customer conversations, so they must never leak. A failed or cancelled attempt must not leave a broken channel behind.

## Solution

An Owner or Admin with a confirmed email clicks **Connect WhatsApp** in Settings › Channels, and Meta's Embedded Signup popup opens. When the popup finishes, the browser sends the authorization code and asset ids to the API. The API completes every server-side step first, and only then stores the channel, so it is all or nothing.

## Decisions

**Config for the browser:**
- `GET /v1/channels/whatsapp/config` returns `{ appId, configId, graphVersion }` (none of them secret), so the same web build works in every environment.
- Member-only; `channels.manage`.

**Connect:**
- `POST /v1/channels/whatsapp/embedded-signup { code, wabaId, phoneNumberId }`. It needs `channels.manage` and a confirmed email (`EMAIL_NOT_VERIFIED` otherwise, FR-AUTH-01).
- In order:
  1. **Beta limit.** The workspace may have at most **1** WhatsApp channel that is not disconnected, else `409 PLAN_LIMIT_REACHED` (a new error code).
  2. **Already taken.** A number already routed to any workspace gets `409 CONFLICT` ("This number is already connected to a workspace").
  3. **Exchange the code** for a business integration system user token: `GET /oauth/access_token` with the app id and secret, server side only.
  4. **Register** the number for Cloud API, with a random 6-digit PIN.
  5. **Subscribe** the app to the WABA's webhooks (`POST /{waba-id}/subscribed_apps`).
  6. **Read the number's details:** display number, verified name, quality rating, messaging limit tier.
  7. **Sync the message templates** (`GET /{waba-id}/message_templates`, all pages).
- **Then, in one database transaction:** insert the `channels` row, two `channel_routes` rows (`wa_phone_number` and `wa_business_account`), and the `wa_templates` rows; then write the audit entry `channel.connected`.
- **Failure handling.** If any Meta call fails, nothing is stored, and the API answers `502 CHANNEL_CONNECT_FAILED` (a new code) with Meta's error turned into plain language. Steps already done on Meta's side (registration, subscription) are harmless to repeat on the next attempt.
- **Cancelled popup.** The browser never calls the API, so nothing is created.

**Secrets:**
- The business token and the PIN go into `channels.credentials_enc`, encrypted with AES-256-GCM using the M1-10 `SecretBox` and `ENCRYPTION_KEY`.
- No endpoint ever returns them. Responses are built from an explicit allowlist of fields, and a test checks every channel response body for the token and the PIN.
- Logs never include them (rule 7).

**Data** (tenant scope, RLS, isolation-suite fixtures):
- `channels`: id, tenant_id, type, name, status (`connected`, `needs_attention`, `disconnected`), external_id (the phone number id), external_meta jsonb (WABA id, display number, verified name, quality, tier), credentials_enc, settings jsonb, last_webhook_at, token_checked_at, timestamps.
- `wa_templates`: id, tenant_id, channel_id, name, language, category, status, components jsonb, quality, rejected_reason, external_id. Unique on `(channel_id, name, language)`.
- `channel_routes` comes from M1-15.

**Reading channels:**
- `GET /v1/channels`: any member. Returns the allowlisted fields: id, type, name, status, display number, verified name, quality, tier, connected at.

**Meta calls:**
- All go through one Graph client in `packages/channels`:
  - the base URL and version come from config (`META_GRAPH_VERSION`, plus a new `META_GRAPH_BASE_URL` with the default `https://graph.facebook.com`, so tests can point at a fake Graph server);
  - a 10-second timeout;
  - Meta's error JSON parsed into a typed `MetaApiError` (code, subcode, message, `fbtrace_id`).

**Web (Settings › Channels, Paper & Pastel):**
- **Connect WhatsApp.**
  - The page loads the Facebook JS SDK only when it opens, and only for users who can connect.
  - It calls `FB.login` with the configuration id (`response_type: 'code'`, `override_default_response_type: true`, the Embedded Signup v4 `extras` from Meta's current docs).
  - It listens for the `WA_EMBEDDED_SIGNUP` session-info `message` event, checking the origin is `https://www.facebook.com` or `https://web.facebook.com`, and takes `waba_id` and `phone_number_id` from it.
  - If the user cancels, the page shows "Connection cancelled. Nothing was changed."
- **Explanation before the popup:** the number must not be active in the regular WhatsApp app, or it must use Meta's coexistence option; you will verify it with a code.
- **After success:** a channel card shows the display number, verified name and quality, plus the reminder card: "Add a payment method in WhatsApp Manager. Meta bills message fees to your WhatsApp Business Account." with an external link.
- **Disabled states:** unverified email (with the reason), the limit reached (with the reason), and roles without `channels.manage`.
- **The sidebar's channel list** shows connected channels.
- **CSP:** allow `connect.facebook.net` (scripts) and `*.facebook.com` (frames). This is recorded in the deploy notes.

## Tests

| AC | Test |
|---|---|
| Your test number connects from the UI and receives a message in staging | **Manual check by you**, with the real test number. There is no staging server yet (Q-08), so this runs on your machine through a tunnel, following the steps added to the setup guide. Automated cover: an integration test of the whole connect flow against a **fake Graph API server** (exchange, register, subscribe, details, templates), and a browser test of the page with a stubbed `FB` SDK (popup finish, cancel). |
| Token and PIN stored encrypted; never returned by any endpoint | Integration test: after connecting, the stored `credentials_enc` decrypts to the token and PIN, and is not the plain text. The responses of `GET /v1/channels`, the connect call and the config call contain neither. Logs contain neither. |
| Second WhatsApp number is refused with `PLAN_LIMIT_REACHED` under beta limits | Integration test: a second connect gets `409 PLAN_LIMIT_REACHED`, and the fake Graph server receives no calls for it. |
| Cancelling the popup leaves no half-created channel | Browser test: on cancel, no API call is made. Integration test: a failure at each Meta step (exchange, register, subscribe, details, templates) leaves zero rows in `channels`, `channel_routes` and `wa_templates`. |

Also covered:
- permissions (an Agent gets `403`);
- an unverified email gets `EMAIL_NOT_VERIFIED`;
- a number connected elsewhere gets `CONFLICT`;
- isolation-suite fixtures for the new tables and routes;
- template pagination;
- axe in both modes for the page states.

## Out of scope

- Disconnect, reconnect and health checks (M1-26).
- Facebook and Instagram (M1-24).
- Coexistence and migration flows beyond the explanation text (verify with Meta later).
- Sending and receiving messages (M1-17, M1-18).
