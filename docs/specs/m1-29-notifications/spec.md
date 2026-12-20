# M1-29: Notifications

Status: done (real browser push delivery is checked in staging, see "Not verifiable here")

References:
- plan §4.5 "Notifications" (event table), §5 (worker job `notifications.push`; Web Push with VAPID), §9 ticket M1-29
- requirements FR-NOT-01 (centre), FR-NOT-02 (Web Push, per-event preferences), FR-NOT-03 (email for channel problems, already sent by M1-26), FR-NOT-04 (sound)
- builds on M1-21 (`notifications` table, mentions), M1-23 (assigned), M1-26 (channel needs attention, its email), M1-19 (realtime `notification.created`)

## Problem Statement

People are told about mentions, assignments and broken channels, but only as rows nobody can see: the bell is an empty placeholder. Nothing reaches someone whose tab is in the background or closed. They cannot choose what reaches them, or how.

## Scope

**Events** (plan §4.5). A cell exists only where the plan marks it; an empty cell cannot be turned on.

| Event | Who | In-app | Sound | Browser push | Email |
|---|---|:-:|:-:|:-:|:-:|
| `new_conversation`: a new or reopened conversation nobody owns | members who can see unassigned conversations | on for Owners and Admins, opt-in for others | same as in-app | opt-in | – |
| `assigned_message`: a customer wrote in a conversation assigned to me | the assignee | on | on | on | – |
| `assigned`: a conversation was assigned to me by someone else | the assignee | on | – | on | – |
| `mention`: @mention in a note | the mentioned member | on | – | on | – |
| `channel_needs_attention` | Owners and Admins | on | – | on | on |

**Preferences**: "Turning an event off stops it on that channel only" means one switch per event and delivery channel.
- Stored per membership, so each workspace has its own. Only changes from the defaults are stored, in `memberships.notification_preferences`, a jsonb column.
- Shown in Settings › Profile › Notifications.
- **Sound** plays in an open tab when the in-app notification arrives, so it needs in-app on. The page says so.

**Notification centre**: the bell in the top bar.
- It shows the unread count, read out as "3 unread notifications".
- A popover lists the latest 20, newest first. Each says what happened, in words, and links to the conversation, or to Settings › Channels for a channel problem.
- Opening an item marks it read. There is also "Mark all as read".
- New ones arrive live through the existing `notification.created` event.

**Browser push** (Web Push with VAPID):
- A member turns it on per device in Settings › Profile › Notifications. The browser's permission prompt follows a click, never on load.
- A service worker (`/sw.js`) shows the notification. Its `tag` is per conversation, so a new one replaces an older one. Clicking it opens the conversation.
- The push text names the event and the contact or channel, never a message or note body (lock screens are public).
- Subscriptions the push service says are gone (404, 410) are deleted.

**Email** for channel problems: already sent by M1-26 to Owners and Admins. It now follows the `channel_needs_attention` email switch.

Out:
- other FR-NOT-01 events (handoff to team, orders, quota, tasks): later milestones
- daily digest
- per-device push preferences: one switch per event covers all of a member's devices

## Design

### Shared (`packages/shared/src/notifications.ts`)
- `NOTIFICATION_TYPES` grows to the five events.
- `NOTIFICATION_CHANNELS` lists the channels available to each event.
- `defaultPreference(role, event, channel)`, and `resolvePreferences(role, overrides)` → the full matrix.
- Zod schemas for:
  - the preferences response and a single-switch update `{ event, channel, enabled }`
  - the notification list
  - mark-read `{ ids } | { all: true }`
  - a push subscription `{ endpoint, keys: { p256dh, auth } }`

### Data (migration 0026)
- `memberships.notification_preferences jsonb NOT NULL DEFAULT '{}'`, a platform table read by tenancy.
- `push_subscriptions`, a platform table: a subscription belongs to a person's browser, not to a workspace.
  - columns: `id`, `user_id` (references users, on delete cascade), `endpoint` (unique), `p256dh`, `auth`, `user_agent`, `created_at`, `last_used_at`, `failure_count`
  - it is never logged
  - written by the users module, read by the worker's platform module
- `notifications` gains an index for the unread count: `(tenant_id, membership_id) WHERE read_at IS NULL`.

### API
- `GET /v1/notifications?cursor=`: your notifications in this workspace, newest first, with `unreadCount`.
- `POST /v1/notifications/read` with `{ ids }` or `{ all: true }`.
- `GET /v1/me/notification-preferences`: the resolved matrix, plus `push: { publicKey | null }` (null when the server has no valid VAPID keys).
- `PUT /v1/me/notification-preferences` with `{ event, channel, enabled }`. A channel the event does not have answers 422.
- `POST /v1/me/push-subscriptions` saves a subscription (an upsert by endpoint, moved to the caller's user). `DELETE /v1/me/push-subscriptions` with `{ endpoint }` removes the caller's own.
- All of these use `@RequirePermission()` (any member) and Zod bodies.
- Existing writers keep their inline in-app row, now filtered by the recipient's in-app switch, and queue a push job for recipients whose push switch is on:
  - mentions (notes)
  - assignments (ownership)

### Worker (platform module: it reads memberships, users and subscriptions)
- `NotificationsService`:
  - `deliver(tenantId, recipients, type, data)` applies preferences, inserts the in-app rows (inside withTenant), publishes `notification.created` and queues push.
  - `onInbound(tenantId, conversationId, { opened })`: `assigned_message` to the assignee, or `new_conversation` to the members who can see it while unassigned (when the message created or reopened it).
- The inbound pipeline queues `notifications.inbound` after it commits, so a retry cannot double-notify: the job id is the message id.
- `notifications.push` (queue `notifications`):
  - loads the member's subscriptions and sends with `web-push`; the VAPID subject is `APP_URL`, the TTL 1 hour
  - the topic is the conversation, so the push service replaces older pushes too
  - deletes 404 and 410 subscriptions, retries other failures twice
- Channel health (M1-26) moves its notification and email onto `deliver`, so both follow the preferences.

### VAPID keys
- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` already exist as required variables.
- `pnpm env:init` now generates a real P-256 pair for local development.
- The sandbox generates one into its state folder.
- A placeholder value means push is off: `publicKey: null`, and the page says browser notifications are not set up on this server.

### Web
- `NotificationsButton`: count badge (on the bell, since Astryx drops end content on icon-only buttons; the button label carries the count), popover list, mark read, live updates. On `notification.created` it plays a short tone (Web Audio, about 150 ms, no file) when that event's sound switch is on.
- Settings › Profile › Notifications:
  - the device's push state: unsupported, not set up on the server, blocked in the browser (with how to allow it), off (button to turn on), or on (button to turn off)
  - one group per event (a fieldset named by the event's title and lead) with one Switch per channel the event has; channels it does not have are not shown, and Sound is disabled, with the reason, while In app is off
- `public/sw.js`: the service worker that shows the push notification and opens the conversation when it is clicked.

### Dependency
`web-push` 4.x (MPL-2.0, used unmodified as a library; its dependencies are `http_ece`, `jws`, `asn1.js` and `https-proxy-agent`). It is the reference implementation of the VAPID and aes128gcm specs (RFC 8292, RFC 8291).

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Assigning a conversation pushes a browser notification to the assignee within 3 seconds (plan M1-29) | API int: assigning queues `notifications.push` for the assignee immediately, and not when their push switch is off. Worker int: a fake push service (local HTTPS endpoint from a real subscription key pair) receives the request within 3 s of the job being queued; the payload decrypts (RFC 8291) to the title and URL with no message text; 410 deletes the subscription. Service worker unit: a push payload becomes the notification title, body, tag and URL; a click opens the URL. |
| Turning an event off stops it on that channel only (plan M1-29) | Shared unit: defaults per role and event, unavailable cells. API int: turning off push for `assigned` stops the push job but the in-app row is still written; turning off in-app stops the row but push still goes; a cell that does not exist answers 422; each workspace keeps its own preferences. Worker int: `new_conversation` goes to an Owner and not to an Agent until they opt in; email for a channel problem stops when its email switch is off. Browser: the matrix toggles one switch and sends only that change. |
| Notification centre (FR-NOT-01) | API int: list newest first with unread count, mark some and all read, another member's are never listed, cross-workspace isolation. Browser: badge count, list items and links, mark read, a live event adds one and plays the tone only when sound is on. e2e: axe on the open centre and the Notifications settings in both modes. |
| Inbound events (plan §4.5) | Worker int: a customer message in an assigned conversation notifies the assignee once (a redelivered webhook does not notify again); a new conversation notifies Owners and Admins. |

## Test evidence

- Shared unit `packages/shared/test/notifications.test.ts`: 17 passed.
- API integration `apps/api/test/notifications.int.test.ts`: 14 passed. Notes, ownership, isolation and home: 32 passed. API unit: 49 passed.
- Worker integration `apps/worker/test/notifications.int.test.ts`: 6 passed (fake push service, RFC 8291 decrypt, VAPID JWT, 404/410 cleanup, coalescing, preference switches). Full worker integration: 69 passed.
- Web unit `src/notifications/sw.test.ts`: 3 passed. Browser `src/notifications/notifications.browser.test.tsx`: 15 passed. Full browser suite: 152 passed.
- e2e `app.spec.ts` on chromium-desktop: 20 passed, including the M1-29 axe check in light and dark at 375 and 1280.
- Sandbox: the centre (light, dark, 375 px) and Settings › Profile › Notifications looked at in a real browser.
- Note: a live event that arrives while the bell's first load is still in flight is folded into that same request (TanStack Query dedupes). The first response is read after the row was written, so nothing is lost.

## Not verifiable here

Delivery through a real browser push service (FCM for Chrome, Mozilla autopush) to a real device needs a deployed HTTPS origin. It is checked in staging. Here the push request is checked byte for byte against a fake push service.
