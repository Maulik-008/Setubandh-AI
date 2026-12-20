# M1-28: Home

Status: built

References:
- plan §4.3 "Home", §5 (worker job `metrics.home`, 5-minute rollup; API `GET /home/summary`), §9 ticket M1-28
- builds on M1-16/M1-24 (channels), M1-26 (channel health on the card), M1-18 (messages), M1-20 (visibility rules), M1-10 (invitations), M1-09 (email verification)

## Problem Statement

After signing in, an Owner sees a placeholder. Home must answer three questions at a glance:
- what is left to set up
- how busy the workspace is today
- who is waiting for an answer

It must also say whether each channel is healthy.

## Scope

In:
- **Setup checklist**, until complete. Shown to members who can do the setup (`channels.manage`, which Owners and Admins have). Five items, each linking to the place it is done:
  - verify email: offers the resend link, as the unverified banner does
  - connect WhatsApp
  - connect Facebook or Instagram
  - invite a teammate
  - send your first reply from Orbit
- **Four numbers** for today, in the workspace time zone, from a rollup the worker refreshes every 5 minutes (`metrics.home`). The page shows when they were computed.
- **Waiting for a reply**: open conversations the viewer may see (M1-20 visibility) whose last message is from the customer, oldest wait first. A wait pill turns amber after 15 minutes and coral after 60. Only the oldest 10 are listed, with the total count.
- **Channels**: one health card per channel that is not disconnected. It reuses the Settings card without its actions. A link to Settings › Channels appears when one needs attention.
- **Empty state** when there is no active channel: an icon, "Connect your first channel", an ink **Connect WhatsApp** button and a secondary "Connect Facebook or Instagram". Both go to Settings › Channels, which owns the connect flows (the SDK load, the verified-email gate and the beta limits). Members without `channels.manage` are told to ask an Owner or Admin.
- The numbers, the waiting list and the checklist refresh live: the Home query sits under the conversations key that realtime events already invalidate. It also refetches when Home is opened again.

Out:
- business hours in the median (plan says not in MVP 1)
- per-agent stats and reports (M6)
- starting a connect flow from Home itself

## Design

### Definitions

The tiles are workspace-wide and the same for every member: they are counts, never conversation content. The waiting list follows each viewer's visibility.

| Tile | Definition |
|---|---|
| Open conversations | `status = 'open'` now |
| Unassigned | `status = 'open'` and no assignee |
| New chats today | Conversations whose first message from the contact (`direction = 'in'`, `sender_type = 'contact'`) was sent today, in the workspace time zone |
| Median first reply | For conversations whose first contact message was sent in the last 7 days: the median of (first human reply − first contact message) over those that have a reply. Unanswered ones are left out, and the sample size is stored. A human reply is an outbound message from an agent in Orbit or a person in Meta's own inbox (`sender_type` `agent` or `outside`). |

Details:
- "Today" starts at `date_trunc('day', now() AT TIME ZONE tz) AT TIME ZONE tz`.
- Times use `sent_at`. Messages are partitioned on `created_at`, and `created_at >= sent_at`, so `created_at >= <start>` is added as a safe filter that skips old partitions.
- "Waiting since" is the first contact message after the last outbound message.
- Checklist "first reply from Orbit" means a message with `sender_type = 'agent'`.
- "Invite a teammate" is done when the workspace has another member or any invitation.

### Data (migration 0025)

`home_metrics`, one row per workspace:
- `tenant_id` (primary key, references tenants, on delete cascade)
- `open_count`, `unassigned_count`, `new_today`
- `median_first_reply_seconds` (null when nothing to measure), `first_reply_sample`
- `day` (the workspace-local date of "today")
- `computed_at`

RLS uses USING and WITH CHECK, forced. A seed row goes in the isolation suite.

### Worker

`modules/metrics` `HomeMetricsService.compute(tenantId, now)`. It reads the time zone (a platform row, passed in by the fan-out), runs the counts inside `withTenant`, and upserts the row.

`PlatformProcessor` adds:
- `platform.home-metrics`, every 5 minutes and once at boot: queues `metrics.home` for every workspace whose status is `trialing`, `active` or `past_due`. The job id is `home-<tenant>-<5-minute bucket>`, so a repeat is a no-op.
- `metrics.home`: one workspace's compute.

### API

Module `modules/home`. `GET /v1/home/summary` with `@RequirePermission()`, so any member can read it:

```
{
  metrics: { openCount, unassignedCount, newToday, medianFirstReplySeconds, firstReplySample, computedAt } | null,
  waiting: { total, items: [{ conversationId, contactName, channelType, preview, waitingSince }] },
  checklist: { emailVerified, whatsappConnected, metaConnected, teammateInvited, firstReplySent } | null
}
```

- `checklist` is null for members without `channels.manage`.
- `metrics` is null until the first rollup.

Sources:
- Members and invitations are platform rows, read through `TenancyService`.
- Email verification is read through the users service.
- Conversations come through `InboxAccessService`, which already owns visibility.

Schemas live in `packages/shared/src/home.ts`.

### Web

`pages/app/HomePage.tsx`, top to bottom:
- **Title row:** the h1 and, when there are channels, the one ink action "Open inbox".
- **Checklist:** "n of 5 done", a list of items. A done item shows a check icon and the word "Done", never colour alone. An open item is a link to where it is done. Verify email is a "Send the link again" button.
- **Tiles:** four cards, each with a mono label, a big tabular number and an icon chip in its own hue. The median reads "4 min" or "1 h 20 min", or "No replies yet" with nothing to measure. A caption says "Updated 14:05" or, before the first rollup, "Numbers appear within 5 minutes".
- **Waiting list:**
  - rows link to `/inbox/:id`, each with the contact name, a channel badge, the preview and a wait pill: neutral under 15 min, amber from 15, coral from 60
  - the clock ticks every 30 s
  - empty: "Nobody is waiting."
  - "Show all in the inbox" when more than 10 are waiting
- **Channels:** ChannelCard grid. A card that needs attention adds a link to Settings › Channels.
- **States:** loading skeletons; an error banner with retry.
- **Live updates:** the query key is `[ws, 'conversations', 'home']`.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Tiles match raw counts in tests (plan M1-28) | Worker int: a seeded workspace in `Asia/Kolkata`, with each case below. The compute matches hand counts, and a second workspace's data never counts. Cases:<br>• open, assigned and resolved conversations<br>• a first contact message at 23:30 UTC yesterday, which is today in Kolkata<br>• one from yesterday in Kolkata<br>• a reopened conversation<br>• replies by an agent, by `outside` and by the system (ignored)<br>• an unanswered conversation<br>• an 8-day-old one<br>Fan-out queues one job per live workspace and none for a suspended one. API int: the summary returns the rollup row. |
| Checklist items tick themselves as the actions happen (plan M1-28) | API int: a new workspace starts all false except what is true. Each item turns true after its action:<br>• verify the email<br>• connect a WhatsApp channel row<br>• connect a Messenger row<br>• invite<br>• an agent message<br>An Agent gets `checklist: null`. Browser: Home refetches when a realtime event arrives, and the item shows Done. |
| Waiting list (plan §4.3) | API int: only open conversations whose last message is the customer's, oldest wait first, waiting-since equals the first unanswered message, an Agent sees only visible ones, total counts all. Browser: pills neutral, amber and coral by age; empty state; rows link to the thread. |
| Channels and empty state (plan §4.3) | Browser: one card per active channel with health; with no channel the empty state with Connect WhatsApp (ink) and Connect Facebook or Instagram, and the no-permission text for an Agent. e2e: axe on Home in both modes. Sandbox: screenshots light, dark, 375 and 1440. |

Also: `isolation` (no path ids; `home_metrics` in the RLS suite).

## Not verifiable here

Nothing depends on Meta.

## Test evidence

- Worker integration (`apps/worker/test/home-metrics.int.test.ts`, 5 tests): the rollup matches hand counts in a workspace on India time. That includes a first message at 23:30 UTC that is already today, a reopened conversation, replies by an agent, by `outside` and by the system, and an unanswered and an 8-day-old conversation. The same instant is still yesterday in Los Angeles. A later run rewrites the row. The fan-out queues one job per live workspace once per 5-minute bucket and none for a suspended one. The job refuses bad data.
- Database isolation suite: `home_metrics` has RLS, FORCE, the policy, the index and a seed row.
- API integration (`apps/api/test/home.int.test.ts`, 4 tests):
  - each checklist item turns true after its action; a disconnected channel no longer counts, a reply sent outside Orbit does not tick the reply step, and an Agent gets no checklist
  - the waiting list order and waiting-since: a failed reply and a system event leave the customer waiting, an answer from Meta's inbox does not, and an Agent sees only visible conversations
  - the rollup row is returned
  - 401 without a session and 403 in another workspace
- Browser (`apps/web/src/pages/app/home.browser.test.tsx`, 11 tests):
  - tiles and the "numbers appear" state; waiting order, pills, links and empty state; "See all" past 10
  - the checklist refetches on a realtime event and ticks; it is hidden when complete; the verification link resend
  - channel cards without actions plus "Fix in Settings"; the first-channel state; retry after a failed load
- Unit: `formatDuration`, 8 cases.
- e2e: Home with every section is axe clean at 375 and 1440 in light and dark. The screen sweep (axe, no sideways scrolling) still passes.
- Sandbox, 5,000 open conversations: the rollup ran on the 5-minute schedule (4,256 open, 3,410 unassigned, median under a minute). The waiting query took 2.3 s with per-row subqueries and 6 ms after the rewrite to one aggregate pass. Screenshots checked: light and dark at 1440, a phone at 375 (two tile columns), and an Agent (no checklist).
- The Home screenshot baselines were removed. CI's refresh-screenshots run makes new ones from its own browsers (docs/testing.md).

Follow-up if a workspace grows large: the waiting list reads the messages of every open conversation. A `waiting_since` column on conversations would make it constant-time.
