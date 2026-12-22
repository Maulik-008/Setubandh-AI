# M1-24: Connect Facebook Pages and Instagram

Ticket: M1-24
Status: built (real-Meta staging check pending, see "Not verifiable here")
Plan: [docs/plan/01-mvp-1-unified-inbox.md §4.2 "Connect Facebook and Instagram", §5, §9 week 6](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- FR-CH-02 (connect Facebook Pages through Facebook Login for Business; the tenant picks Pages)
- FR-CH-03 (connect the Instagram professional account linked to a connected Page; DMs only in MVP 1)
- FR-CH-09 (connection limits with a clear message)
- §10.3 (tenant flow), §10.8 (permissions), §10.9 (token storage)

## Problem Statement

A business can connect WhatsApp, but not its Facebook Page or Instagram account. Customers who write on Messenger or Instagram never reach the shared inbox.

## Scope

In:
- **Connect Facebook and Instagram** in Settings › Channels for Owners and Admins (`channels.manage`).
- Facebook Login for Business through the JS SDK, with its own configuration id (`META_FBL_CONFIG_ID`). The configuration asks for the MVP 1 permissions only: `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `instagram_basic`, `instagram_manage_messages`, `business_management`. Comment permissions wait for M5.
- Server side: the code is exchanged for a user token, then for a long-lived user token. Pages come from `me/accounts`, with each Page's token and linked Instagram professional account.
- A Page picker that lists every Page with:
  - its Instagram account when one is linked
  - "Connected" for assets this workspace already has
  - "Connected to another workspace" for assets routed elsewhere
  - fix-it steps when no Instagram professional account is linked. A personal Instagram account cannot be linked, so it lands here too: the guidance, never an error.
- For each chosen asset:
  - the Page is subscribed to the app (`subscribed_apps` with `messages`, `messaging_postbacks`, `message_reads`, `message_deliveries`, `message_echoes`, `message_reactions`, plan §5)
  - the Page token is stored sealed (AES-256-GCM)
  - a channel row is created (`messenger` routed by `fb_page`, `instagram` routed by `ig_account`)
- Beta limits: Facebook Pages 2, Instagram accounts 2 (`BETA_CHANNEL_LIMITS`). A refused connect makes no Meta call.
- Audit `channel.connected` per channel.
- The sandbox's fake Meta gains a Facebook Login dialog, Pages (one with a linked Instagram account, one without), the token exchanges, `me/accounts` and Page `subscribed_apps`.

Out (later tickets):
- Parsing and sending Messenger and Instagram messages (M1-25). Until then a routed delivery is stored, routed to the workspace and acknowledged, but creates no messages.
- Health, reconnect and disconnect (M1-26).
- Comments (M5), the Human Agent tag (P1).

## Design

**Shared (`channels.ts`).**
- `facebookConfigResponseSchema` has the same shape as the WhatsApp config.
- `facebookPagesRequestSchema {code}`.
- `facebookPagesResponseSchema {sessionId, pages: [{pageId, name, state, instagram: {accountId, username, state} | null}]}`, where `state` is one of `available`, `connected_here` or `connected_elsewhere`.
- `facebookConnectRequestSchema {sessionId, pageIds: metaId[], instagramAccountIds: metaId[]}` (strict, at least one id, at most 10 each).
- `facebookConnectResponseSchema {channels: ChannelResponse[]}`.
- `ChannelResponse` gains `username` (the Instagram handle, else null).

**Connect session.** The Pages step and the connect step are two requests, and Meta's code is single use. The API therefore keeps the session in Valkey as `fbconnect:{sessionId}` (random 128-bit id) for 15 minutes:
- The value is sealed with the same secret box as `credentials_enc`, so Valkey never holds a token in plain text.
- It holds the tenant, the user and each Page's id, name, token and Instagram account.
- Connect reads it, checks the tenant and user match, and deletes it after a successful connect.
- A missing or expired session answers 422 with field `sessionId`: "This sign-in has expired. Connect again."

**Channels package (`meta/pages.ts`).**
- `exchangeLongLivedUserToken`: `oauth/access_token?grant_type=fb_exchange_token`.
- `listManagedPages`: `me/accounts?fields=id,name,access_token,instagram_business_account{id,username}`, every page, with a loop guard.
- `subscribePage`: `POST {page-id}/subscribed_apps` with `subscribed_fields`, using the Page token.
- `sealPageCredentials` / `openPageCredentials`.
- Steps for errors: `exchange`, `extend`, `pages`, `subscribe`. `describeFacebookConnectError` turns Meta codes into plain language that ends "Nothing was saved.".

**DB.** There is no new table, and no new column (the `channels` columns already fit). `external_meta` becomes a union:
- `MessengerChannelMeta {pageId}`
- `InstagramChannelMeta {pageId, username}`

The Page id is kept on the Instagram channel because Instagram messages are sent through the Page (M1-25). No migration: `external_meta` is jsonb.

**API (`modules/channels`).**
- `GET /v1/channels/facebook/config` with `channels.manage`.
- `POST /v1/channels/facebook/pages {code}` with `channels.manage` and verified email. It runs exchange, extend and pages, stores the session, and answers the picker data. The states are read from `channel_routes` by explicit ids.
- `POST /v1/channels/facebook/connect {sessionId, pageIds, instagramAccountIds}` with `channels.manage` and verified email:
  - every id must be in the session, else 422
  - limits per type, counting every status but disconnected, before any Meta call
  - an asset already routed answers 409 "This Page is already connected to a workspace." (or "…Instagram account…")
  - `subscribePage` once per distinct Page (an Instagram account subscribes its Page)
  - then one transaction under the workspace's advisory lock: limits again, channels and routes. The unique route index turns a race into 409.
  - audit per channel, then the response
- `ChannelsRepository` generalises `countActive(type)` and gains `createMetaChannels`.

**Web (Settings › Channels).**
- A secondary "Connect Facebook and Instagram" button beside WhatsApp's. The ink CTA stays WhatsApp's empty-state action, or nothing when channels exist.
- It loads the SDK with the shared loader and calls `FB.login(cb, {config_id, response_type: 'code', override_default_response_type: true})`.
- It posts the code, then opens a **dialog** with the picker:
  - one fieldset per Page, with a Checkbox "Messenger" and, when linked, a Checkbox "Instagram @username"
  - "Connected" and "Connected to another workspace" rows are shown disabled, with that text
  - Pages without Instagram show a collapsible "No Instagram professional account" with the fix-it steps and a link to Meta's help
- "Connect" is the dialog's ink button. With nothing chosen it shows an inline error; it is never disabled.
- Errors appear in a Banner inside the dialog, and success in a toast ("2 channels connected"). The list refreshes.
- `ChannelCard` shows a Messenger or Instagram badge and `@username`.

**Sandbox.**
- Fake SDK: `FB.login` opens `/dialog/embedded-signup` or `/dialog/facebook-login`, chosen by the configuration id. The sandbox gets the Facebook configuration id from the app's env (`META_FBL_CONFIG_ID`).
- The dialog lists the sandbox Pages and returns a code.
- Graph handles the code exchange, `fb_exchange_token`, `me/accounts` and `{page}/subscribed_apps` with Page tokens.
- State seeds two Pages:
  - "Sandbox Boutique" with `@sandbox.boutique`
  - "Sandbox Café" with no Instagram professional account

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| A test Page and its Instagram account connect, and their webhooks reach the workspace | API int (fake Graph): pages lists both Pages with states and the Instagram account; connect stores a `messenger` and an `instagram` channel with sealed tokens and routes `fb_page`/`ig_account`, and subscribes the Page with the plan's fields; a signed `page` webhook for that Page is stored routed to the workspace. Sandbox: the whole flow in a browser with no credentials. **Real Meta (staging) is pending: it needs the Meta app and test assets (M1-08); see "Not verifiable here".** |
| A personal or unlinked Instagram account shows the guidance instead of an error | API int: a Page without `instagram_business_account` answers `instagram: null` (200); browser: the picker shows the fix-it steps for that Page and still lets its Messenger connect |
| Limits and conflicts | API int: a third Page answers 409 `PLAN_LIMIT_REACHED` with no Graph call; an asset routed in another workspace answers 409 and stores nothing; a Meta failure on subscribe stores nothing (502 with the step); an expired or foreign session answers 422; agent 403 |
| Tokens never leave the server | API int: no response or log line contains a token; Valkey holds only sealed data |

Also:
- isolation: no new path ids;
- route-permission unit test for the new routes;
- e2e axe of the picker dialog in both modes;
- docs: `docs/guides/meta-dev-setup.md` gains the Facebook Login for Business configuration, and the sandbox guide gains the flow.

## Not verifiable here

Connecting a real Page and Instagram account in staging needs the Meta app, its Facebook Login for Business configuration and test assets (plan §5, M1-08). This is the same pending real-Meta check as M1-15 to M1-17 (`docs/guides/meta-dev-setup.md` §6a). The fake Meta covers the same calls.

## Test evidence (2026-12-20)

- Unit: `pnpm test` green in all 12 packages (fake Meta 10/10 with 2 new Facebook Login tests; route-permission test covers the three new routes); `pnpm lint`, `pnpm typecheck`, `pnpm ui:audit` (0 errors).
- Integration: API 211/211, 9 of them in `facebook-connect.int.test.ts` (both ACs, limits before any Meta call, a Page taken by another workspace, a subscribe failure storing nothing, an expired code, a foreign session, no token in any response, log or Valkey value).
- Browser: 4 new in `channels.browser.test.tsx` (connect flow, guidance for a Page without Instagram, API error inside the dialog, cancel) and 1 in `shell.browser.test.tsx` (each sidebar channel shows its own icon).
- e2e: `channels.spec.ts` 5/5, with axe on the picker in light and dark at 375 and 1280 px; `app.spec.ts` 14/14.
- Sandbox (`pnpm sandbox`, owner): *Connect Facebook and Instagram* → the fake Facebook Login → the picker lists *Sandbox Boutique* (Messenger and `@sandbox.boutique`) and *Sandbox Café* (fix-it steps). An empty choice shows "Choose at least one…". Connecting both Boutique assets stores a `messenger` and an `instagram` channel, routes `fb_page` and `ig_account`, two `channel.connected` audit rows, and subscribes only the Boutique Page with the plan's six fields. Opening the picker again shows both as "Already connected to this workspace". No console errors. Screenshots looked at in light, dark and at 375 px; they showed that every sidebar channel used the WhatsApp icon, which is fixed (one shared `CHANNEL_ICON` map).
