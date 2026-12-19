# M1-20: Inbox list

Ticket: M1-20
Status: done (2026-12-19)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §8, week 4](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- P2-06, FR-INBOX-01..05, 08
- §11.3 `conversations` (`unread_count`, `last_activity_at`, `last_message_preview`)
- §14 list layout (search, views, rows)

## Problem Statement

M1-18 stores conversations and M1-19 tells browsers when they change, but there is no inbox to look at. Agents need one list across channels, newest first, with views (All, Mine, Unassigned, Resolved), a channel filter and search. A shop with thousands of conversations must still scroll smoothly. Opening a conversation must clear its unread count.

## Solution

**Database (migration `0018_inbox_list.sql`).**
- `contacts_name_trgm_idx`: a GIN trigram index for name search.
- `conversations_tenant_assignee_status_idx`: serves the Mine and Unassigned views.
- `app_message_search_vector(content jsonb)`: an IMMUTABLE function giving `to_tsvector('simple', …)` over text, caption, file name and title.
- `messages_search_idx`: a GIN index on that function.

**Shared (`packages/shared/src/inbox.ts`).**
- `conversationListQuerySchema`: `view`, `channelId`, `q` (trimmed, at most 100 characters), `limit` (1–100, default 50) and `cursor`.
- The counts, list-item and list-response schemas.
- `appEventSchema` gains `conversation.changed {tenantId, conversationId}`.

**API (`apps/api/src/modules/inbox`).**

| Route | Permission | Does |
|---|---|---|
| `GET /v1/conversations` | any member | Lists conversations newest first (`last_activity_at`, then `id`), filtered by view and channel, with keyset pagination; returns `{data, nextCursor}` |
| `GET /v1/conversations/counts` | any member | Counts per view, for the same visibility and channel filter |
| `POST /v1/conversations/:id/read` | any member | Sets `unread_count = 0` and publishes `conversation.changed`; a conversation the member cannot see answers 404 |

How the list works:
- **Visibility.** The `inbox.view_all` / `inbox.view_unassigned` rules from M1-19 apply to every route. An Agent sees their own conversations, plus unassigned ones when they hold `view_unassigned`.
- **Search** looks for the query in three places: the contact name (`ILIKE`, wildcards escaped); any message, through full-text search with `websearch_to_tsquery('simple', q)`; and the phone number, when the query has at least 3 digits.
- **Cursor.** The cursor is an opaque base64url `[last_activity_at text, id]`. A cursor that cannot be read answers 422 `VALIDATION_FAILED`.
- **Assignee names** come from `MembershipService.names`. A removed member shows as "Former member".

**Web (`apps/web/src/pages/app/inbox`, `src/api/inbox.ts`).**
- **Routes and URL.** The route is `inbox/:conversationId?`. Filters live in the URL: `view` (left out for `all`), `channel` and `q`. A row link keeps the query string, so going back returns the same list.
- **`InboxToolbar`.**
  - A search box, which writes to the URL 300 ms after typing stops, replacing the history entry.
  - A `TabList` of views, each with a compact count.
  - A channel `Selector`, shown when more than one channel is connected.
- **`ConversationList`.**
  - Virtualised with TanStack Virtual: about 22 rows are in the DOM whatever the list length.
  - The next page loads when the end is 10 rows away.
  - `aria-setsize` and `aria-posinset` give the position in the whole list.
  - Every state is designed: loading skeleton, error with retry, empty for search, empty per view, and no channels (links to Settings › Channels).
- **`ConversationRow`** shows:
  - the avatar with a channel glyph;
  - the name, bolder when unread;
  - the last message;
  - the mono time;
  - the unread badge;
  - the assignee avatar.

  Screen readers hear the channel, the unread count and the assignee as text.
- **`ConversationPane`.** It shows the contact header. The thread and composer arrive in M1-21. Below `lg`, the list and the pane are separate screens.
- **Unread on open.** Opening a conversation posts read and zeroes the row's unread count in the cache at once (optimistic).
- **Live updates.** Realtime events mark `[workspaceId, 'conversations', …]` stale (M1-19), so the list and counts refetch.

## Decisions

- **The unread count is shared by the team.** §11.3 stores `unread_count` on the conversation, not per member. "Clears its unread count for that user" is therefore met by clearing it for everyone who can see the conversation. Per-member read state would need a new table and is not in MVP 1.
- **Counts follow the channel filter, not the search.** The tabs say how much is in each view. Search narrows only the list.
- **Instagram-handle search waits for M1-25**, when Instagram contacts exist.
- **Invalidate, do not patch** (as in M1-19). Measured in the sandbox: a second browser shows a new message at the top 269–364 ms after it is sent.
- **List pane width.** The pane is 340 px from `lg` and 432 px from `xl`, so all four tabs fit at 1280 px. Below `xl` the tab strip scrolls sideways instead of truncating.
- **A channel `Selector`, not chips.** Chips truncated channel names, and their pressed state was too faint in dark mode.
- **`@tanstack/react-virtual` is pinned at 3.15.3.** The repo's minimum-release-age policy rejected 3.15.4, which was published the day before.

## Acceptance criteria and tests

| Criterion | Test |
|---|---|
| 5,000 conversations scroll smoothly | API: `apps/api/test/conversations.int.test.ts`, 5,000 conversations and 20,000 messages within time bounds; cursor paging over 120 rows with ties. Web: `inbox.browser.test.tsx` "AC: thousands of conversations…" (5,000 rows: under 40 in the DOM, six cursor pages load while scrolling). Sandbox, production build, 5,000 conversations: frames p50 17 ms, p95 33 ms, no long tasks; API list 29 ms, counts 9 ms, search about 50 ms |
| Search finds a conversation by a word from a message | API: `conversations.int.test.ts` search AC (message word, name, phone). Web: "AC: search finds…" (one debounced request, `?q=` in the URL); "a search with no match…" |
| Opening a conversation clears its unread count for that user | API: `conversations.int.test.ts` read AC (count zeroed, `conversation.changed` published; 404 when not visible). Web: "AC: opening a conversation clears…". Sandbox: `unread_count` is 0 in the database after opening |
| Views, channel filter and counts; filters in the URL | `conversations.int.test.ts` views and counts for owner and agent, channel filter; web "a view tab and the channel filter…" |
| Every state designed | Web: no-channels empty state, error with retry, search empty state; realtime refresh |
| Tenant isolation | Isolation suite: `POST /v1/conversations/:id/read` across tenants |
| Accessibility | `apps/web/e2e/app.spec.ts` axe sweep of `/inbox` with rows, at 375 and 1280 px in light and dark mode (Chromium) |
