# M1-26: Channel health

Status: built (real-Meta check pending, see "Not verifiable here")

References:
- plan §4.2 "Channel health", §4.5 (channel needs attention: in-app and email for Owners and Admins), §6.3 (`DELETE /channels/:id`, `GET /channels/:id/health`), §6.4 (`channel.health`)
- requirements FR-CH-04, FR-CH-05 and the FR-CH-04 AC, §10.9 (daily `channels.health`), P2-11
- builds on M1-16 (WhatsApp connect), M1-21 (send error table with `channelState`), M1-24 (Pages), M1-25 (Messenger and Instagram error table)

## Problem Statement

A channel can stop working while the team keeps answering:
- the Page token is revoked
- the business token expires
- a permission is removed
- the number is unregistered

Today nothing notices. Sends fail one by one with an error, and nobody is told the channel itself is broken. An Owner also cannot disconnect a channel, and cannot reconnect one without creating a new channel and losing its history.

## Scope

In:
- **Auth failure flips the channel.** A send that fails with an error the table marks `needs_attention` (for example 190 token invalid, 200 or 10 permission removed, or WhatsApp 131031 account locked) moves the channel `connected → needs_attention`, with a reason. Then, once per flip:
  - every Owner and Admin gets an in-app notification (`channel_needs_attention`) and an email with an "Open channel settings" button
  - an audit row `channel.needs_attention` is written
  - a `channel.health` realtime event goes to the workspace

  The message itself stays `failed` with its plain reason and the Retry action (M1-21).
- **Daily check.** A repeatable `platform.channels-health` job runs once a day and queues one `platform.channel-check` per channel that is not disconnected. Each check:
  - calls Meta's `debug_token` with the app token (`{app-id}|{app-secret}`) for the channel's token, stores `token_expires_at`, and records the check time in `token_checked_at`
  - flips the channel the same way when the token is invalid, or lacks a messaging permission
  - for WhatsApp, also reads the number's details and stores quality rating and messaging tier (a failure with an auth error flips the channel too)

  A channel already in `needs_attention` is not flipped again or re-notified. The check never moves a channel back to `connected`: only Reconnect does.
- **Last message received.** The worker stores `last_webhook_at` on a channel when an inbound event for it is processed, at most once a minute per channel.
- **Disconnect** (`DELETE /v1/channels/:id`, `channels.manage`). The channel becomes `disconnected` and its routes are deleted, so inbound events stop and the asset can be connected again. Webhooks are unsubscribed at Meta, best effort after the commit:
  - `DELETE /{waba-id}/subscribed_apps`, only when no other live WhatsApp channel here uses that WABA
  - `DELETE /{page-id}/subscribed_apps`, only when neither the Page's Messenger channel nor its Instagram channel is still live here

  Audit row `channel.disconnected`. History stays readable: conversations remain, and sending is refused with `CHANNEL_DISCONNECTED` (already in M1-21). The thread shows a notice in place of the composer.
- **Reconnect** keeps the same channel row, so history stays attached:
  - WhatsApp: Embedded Signup for a number that has a `needs_attention` or `disconnected` channel in this workspace updates that channel's token, details and templates, restores its route, subscribes again and sets `connected`.
  - Facebook and Instagram: the picker shows such assets as `reconnect` (selectable); connecting them updates the existing channels the same way.
  - A disconnected channel counts towards the beta limits again when revived.
  - Audit row `channel.reconnected`.
- **Health in the API.** `GET /v1/channels` and the new `GET /v1/channels/:id/health` return:
  - `status`
  - `statusReason` (`token_invalid`, `permission_missing`, `account_restricted` or null)
  - `lastWebhookAt`
  - `tokenExpiresAt`
  - `checkedAt`
  - quality and tier (WhatsApp)
- **Settings › Channels card** shows the state with plain fix steps per reason, the last message received, the token expiry when known, and quality and tier. Actions:
  - **Reconnect** (opens the matching connect flow) for `needs_attention` and `disconnected` channels
  - **Disconnect** behind a confirmation that explains history is kept and replies stop

  A `channel.health` event refreshes the card live.
- Email template rendering moves to `@setubandh/shared/email` (a subpath export), so the worker can send the channel email. The API's email module re-exports it unchanged.
- Sandbox: the fake Meta answers `debug_token` and `DELETE …/subscribed_apps`, and the simulator gets a "Revoke token" action per business account. After a revoke, the next send fails with 190 and `debug_token` reports the token invalid.

Out:
- The notification centre, sound, Web Push and preferences (M1-29). The rows written here are listed there.
- Home's channel health tile (M1-28).
- Admin lite's cross-workspace channel health (M1-30).
- Re-checking automatically after a reconnect beyond the normal daily run.

## Design

### Database (migration 0024)

- `channels.status_reason text` with a check on the three reasons, null when `connected` or `disconnected`.
- `channels.token_expires_at timestamptz`.
- `token_checked_at` and `last_webhook_at` already exist (M1-16).
- No new tenant table, so no new RLS. `notifications.type` gains the value `channel_needs_attention` (a text column, so no migration is needed for it).

### Shared

- `CHANNEL_STATUS_REASONS`.
- `channelResponseSchema` gains `statusReason`, `lastWebhookAt`, `tokenExpiresAt` and `checkedAt`.
- `META_ASSET_STATES` gains `reconnect`.
- `NOTIFICATION_TYPES` gains `channel_needs_attention`.
- The `notification.created` event's `conversationId` becomes nullable.
- A new `channel.health` app event: `{ tenantId, channelId, status }`.
- `CHANNELS_HEALTH_JOB`, `CHANNEL_CHECK_JOB` and their schemas.
- The conversation response's `channel` gains `status`.
- `email/` holds `layout.ts` and `templates.ts`, moved from the API.

### Channels package

- `debugToken(graph, { appId, appSecret, token })` returns `{ isValid, expiresAt, scopes }`.
- `unsubscribeApp(graph, token, wabaId)` and `unsubscribePage(graph, token, pageId)`.
- The error tables already carry `channelState` (M1-21, M1-25).
- Reason mapping:
  - 190 is `token_invalid`
  - 10 and 200 (permissions) are `permission_missing`
  - WhatsApp 131031 and 368 are `account_restricted`

### Worker (`modules/platform`)

The health logic lives in the worker's platform module: the fan-out reads `channel_routes` across workspaces, which only platform-scope modules may do. Outbound imports `PlatformModule` to call `flag`.

- `ChannelHealthService.flag(tenantId, channelId, reason)` runs in one transaction:
  - update the row only where `status = 'connected'`, returning the row
  - insert a notification for each active Owner and Admin
  - insert the audit row

  After the commit it publishes `notification.created` per member and `channel.health`, and queues one email per Owner and Admin on the `email` queue (no message text, rule 7).
- `outbound.processor` calls `flag` when a `ChannelSendError` has `channelState: 'needs_attention'`.
- `platform.processor`: `platform.channels-health` lists the channels that are not disconnected across workspaces through `channel_routes` (platform scope, ids only), then queues `platform.channel-check` with job id `check-{channelId}-{date}` (3 attempts, exponential backoff). The check loads the channel with `withTenant`.
- The repeatable job is registered at worker start, every day at 03:17 UTC.
- The `meta.event` processors set `last_webhook_at` when the stored value is null or more than a minute old.

### API (`modules/channels`)

- `disconnect`, `health`, and the reconnect branches in the WhatsApp and Facebook connect paths. Every endpoint declares `channels.manage`, except `GET /:id/health`, which needs no permission, like the list.
- `GET /:id/health` and `DELETE /:id` join the cross-tenant fixtures.
- Inbox: the conversation's `channel` carries `status`.

### Web

- `ChannelCard` gains the health rows, the fix steps, and the Reconnect and Disconnect actions. Disconnect uses a confirmation dialog: a destructive outline button, with Cancel as the default focus.
- Reconnect reuses the connect flows.
- The thread shows a `disconnected` notice with a link to Settings › Channels in place of the composer.
- The realtime `channel.health` event invalidates `[workspaceId, 'channels']`.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Revoking the Page token flips the channel and notifies Owners and Admins within one failed send or the next daily check | worker int (fake Graph): a Messenger send failing with 190 marks the message failed, flips the channel to `needs_attention`/`token_invalid`, writes one notification per Owner and Admin (not Agents), queues their emails, an audit row and the events; a second failure does not notify again. The daily check with `debug_token` invalid flips a WhatsApp and a Messenger channel the same way; a valid token stores the expiry and WhatsApp quality and tier and changes nothing else. Sandbox: "Revoke token", then a reply. **Real Meta pending.** |
| Reconnect restores `connected` without losing history | API int: Embedded Signup for the number of a `needs_attention` channel keeps the channel id and its conversations, sets `connected`, clears the reason, stores the new token; the same after Disconnect restores the route; Facebook connect of a `reconnect` Page does the same for Messenger and Instagram; a disconnected revival over the limit is refused. Browser: the card's Reconnect opens the flow. |
| Disconnect unsubscribes and keeps history read-only (FR-CH-05) | API int: `DELETE /v1/channels/:id` sets `disconnected`, deletes routes, calls the unsubscribe (WABA or Page) only when no other live channel uses it, audits; sending then answers `CHANNEL_DISCONNECTED`; an Agent gets 403; another workspace's id is 404. Browser: confirmation dialog; the thread shows the notice instead of the composer. |
| Health panel (FR-CH-04) | API int: list and `GET /:id/health` return reason, last message, expiry and check time; the worker sets `last_webhook_at`. Browser: the card shows each state with its fix steps in light and dark, axe clean. |

Also:
- isolation: the new path ids are added to the cross-tenant fixtures
- the email template unit test
- the sandbox flow, with screenshots checked in light, dark and at 375 px

## Test evidence

- Worker integration 58/58 (`apps/worker/test/channel-health.int.test.ts`, 11 tests: send flip, notify once, Agents not told, daily check valid and invalid, WhatsApp quality and tier, `last_webhook_at`, fan-out job ids).
- API integration 221/221, including 6 channel-health tests in `channels.int.test.ts`, 3 in `facebook-connect.int.test.ts`, and both new paths in the cross-tenant fixtures.
- Web browser 118/118 (card states, Reconnect, Disconnect dialog, thread notice); `realtime/bind.test.ts` covers `channel.health`; e2e `channels.spec.ts` axe clean in light and dark at 375 and 1280; `pnpm ui:audit` 0 findings.
- Meta sandbox 19/19 (`debug_token`, revoke, unsubscribe).
- Sandbox run, screenshots checked in light, dark and at 375 px:
  - **Revoke token** then a Messenger reply: the message fails with its reason, Messenger goes `needs_attention`/`token_invalid`, the Owner gets one notification and one email (Mailpit), and an audit row `channel.needs_attention` is written. A queued daily check flips Instagram the same way.
  - Reconnect from the card: the picker preselects both channels with "Reconnects the existing channel". After Connect the channel ids are unchanged, two `channel.reconnected` audits are written, and a reply is Delivered.
  - Disconnect Instagram: the dialog focuses Cancel, the routes are deleted, the Page subscription is kept because Messenger still uses it, and the thread shows the notice in place of the composer.
- The sandbox run found that `bg-background` is not a theme utility, so the mobile nav strip, inbox panes and bubbles were transparent. They now use `bg-body`.

## Not verifiable here

- What Meta's `debug_token` returns, and the error codes a real revoked Page token, expired business token or removed permission produce, are taken from Meta's documentation. Real recordings join the tests when the Meta app exists (M1-08).
- Email delivery to real inboxes is staging work (Mailpit in the sandbox).
