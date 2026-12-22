# M1-22: 24-hour window and templates

Ticket: M1-22
Status: done (2026-12-20). Built and tested end to end in the sandbox; the real-Meta check of a template send is part of `docs/guides/meta-dev-setup.md` §6a.
Plan: [docs/plan/01-mvp-1-unified-inbox.md §4.4 and §9, week 5](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- FR-INBOX-14 (WhatsApp window awareness), FR-INBOX-15 (Messenger and Instagram 24-hour rule, P0 part only)
- FR-TPL-01 (list and sync templates), FR-TPL-04 (send a template to one contact from the inbox)
- §10.5 error 131047, §10.6 messaging windows, §13 thread header and composer

## Problem Statement

WhatsApp allows free-form replies only for 24 hours after the customer's last message. After that, only an approved template can restart the chat. Messenger and Instagram have the same 24 hours, with no template option in MVP 1. Today the composer always offers free text. Outside the window the send then fails at Meta with error 131047. The agent learns this only after the send fails.

## Scope

In:
- A shared rule, `canSendFreeform(conversation, now)`. The API enforces it, and the UI uses it.
- The API refuses free text or a file outside the window with `CONVERSATION_WINDOW_CLOSED` (409).
- **Header window chip:** "18 h left", amber under 2 hours, coral "Window closed 3 h ago".
- **List row:** a "Window closed" chip.
- **WhatsApp, closed window:** the composer is replaced by the approved-template picker. It has variable fields and a preview. Sending a template is the only option.
- **Templates in the thread:** a sent template shows its text, labelled "Template".
- **Template sync:** templates sync on connect (already in M1-16), and again on `message_template_status_update`. The status is applied at once, then the channel's whole list is fetched again, so a template created in WhatsApp Manager appears too.
- **Instagram and Messenger, closed window:** the composer is disabled with the plan's sentence.
- **A customer reply reopens the window:** the worker already moves `window_expires_at`. The UI picks it up through the realtime list invalidation. The countdown also flips the composer when the window expires while a thread is open.

Out (later tickets or not in MVP 1):
- Creating templates in the app (FR-TPL-02): the template list screen and create form are not in the M1-22 build list. Templates are made in WhatsApp Manager for now.
- The `HUMAN_AGENT` tag (FR-INBOX-15 P1).
- Templates whose header is media, or whose buttons take variables. They need a file or URL per send. They show in the picker, disabled, with "This template needs a file or link, so it cannot be sent from the inbox yet."

## Design

**Shared (`packages/shared`).**
- `window.ts`:
  - `canSendFreeform({ channelType, windowExpiresAt }, now)`: true while `now < windowExpiresAt`, for all three channel types. No window yet (no inbound message) means closed.
  - `windowState(...)` gives `{ open, expiresAt, msLeft }` for the chip.
  - `packages/channels` re-exports both, as the ticket names it there. The web app cannot import `packages/channels` (Node-only crypto), so the code lives in shared.
- `templates.ts`:
  - `templatePlaceholders(template)`: the ordered variables of the header text and the body. Positional `{{1}}` and named `{{first_name}}` are both supported.
  - `renderTemplate(template, values)`: the text the customer sees, also stored as the thread copy.
  - `templateSendable(template)`: false, with a reason, for media headers and variable buttons.
- Content type `template` in `normalisedContentSchema`: `{ type, name, language, text, variables }`. `text` is the rendered body, kept so the thread, previews and search do not depend on the template still existing.
- `conversationListItemSchema` gains `windowExpiresAt`.
- `sendMessageRequestSchema` accepts `{ template: { id, variables: string[] } }` as a third form. Text and file stay as before. A template send carries no text or file.
- `waTemplateSchema` for the picker: `{ id, name, language, category, status, text preview, placeholders, sendable, unsendableReason }`.
- Error code `CONVERSATION_WINDOW_CLOSED` (409): "The 24-hour window is closed. Send an approved template to restart the chat." For Instagram and Messenger the message is the plan's sentence.

**Channels (`packages/channels`).**
- `parseWhatsAppWebhook` passes `entry.id` (the WABA id) on `template_status` events as `wabaId`.
- `WhatsAppSender.sendTemplate` takes ordered header and body parameters. Named parameters are sent with `parameter_name`.

**API.**

| Route | Permission | Does |
|---|---|---|
| `GET /v1/conversations/:id/templates` | `inbox.reply` | Approved templates of the conversation's WhatsApp channel, sendable flag and placeholders; 404 when the conversation is not visible; empty for other channel types |
| `POST /v1/conversations/:id/messages` | `inbox.reply` | Now checks `canSendFreeform` for text and files (409 `CONVERSATION_WINDOW_CLOSED`); accepts a template send in any window state (WhatsApp only; the template must be approved, on the same channel, sendable and have exactly its variables) |

Retry of a failed free-text message outside the window also answers `CONVERSATION_WINDOW_CLOSED`. A failed template can be retried at any time.

**Worker.**
- `message.send` sends `template` content with `WhatsAppSender.sendTemplate`.
- `meta.event` handles `template_status`:
  - finds the channel by WABA id;
  - updates the matching `wa_templates` row (status, rejected reason);
  - after the commit, queues `templates.sync` for that channel. The job id is `templates-{channelId}`, so a burst of updates runs one sync.
- `templates.sync` (new queue `channels`):
  - opens the channel's credentials;
  - fetches `listMessageTemplates`;
  - upserts on (channel, name, language);
  - marks templates that are no longer listed `DELETED`, and keeps their rows so old messages still make sense.

**Web.**
- `WindowChip` sits in the thread header. It ticks every 30 seconds, shows "N h left" or "N min left", turns amber under 2 hours, and turns coral and reads "Window closed N h ago" once closed. Its sr-only text gives the exact end time.
- The `ConversationPane` composer slot chooses between three options:
  - `Composer`, when the window is open;
  - `TemplateComposer`, for closed WhatsApp;
  - `ClosedWindowNotice`, for closed Instagram and Messenger.
- The choice re-runs when the window ends, using the same tick.
- `TemplateComposer`:
  - an explanation line, "Window closed 3 h ago. Send an approved template to restart the chat.";
  - a template Selector, with unsendable ones disabled and their reason;
  - a TextField per variable;
  - a live preview;
  - "Send template" as the ink button.
- Empty state: "No approved templates. Create one in WhatsApp Manager, then it appears here."
- Errors show in a Banner.
- `MessageContent` renders `template` as its text, with a "Template" label above it.
- `ConversationRow` shows "Window closed" when the window is closed and the conversation is open.

**Sandbox.** The fake Meta gains `POST /sandbox/api/template-status` to approve or reject a template, and it sends `message_template_status_update` for real. This lets the status sync be checked with no credentials.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Free text is impossible outside the window (UI and API) | shared unit `canSendFreeform`; API int: text and file sends on a closed window answer 409 `CONVERSATION_WINDOW_CLOSED` and store nothing, retry of a failed text answers 409; browser: closed WhatsApp shows the template picker and no reply box, closed Instagram shows the notice |
| A template with variables sends and appears labelled "Template" | shared unit `renderTemplate`/`templatePlaceholders`; API int: template send stores `template` content and queues it, wrong variable count 422, not approved or other channel 422; worker int: the fake Graph receives the template with its body parameters and the message moves to `sent`; browser: fill variables, preview updates, send posts the template; thread shows "Template" |
| A customer reply reopens the window and the composer returns | worker int (exists, M1-18): inbound moves `window_expires_at`; browser: after a `message.received` refetch with a new `windowExpiresAt`, the reply box returns; browser: the countdown flips to the picker at expiry |
| Template sync on status update | worker int: a `template_status` webhook updates the row and a `templates.sync` job upserts the fetched list and marks missing ones `DELETED` |

Also:
- an isolation fixture for `GET /v1/conversations/:id/templates`;
- e2e axe on the closed-window composer, in light and dark;
- a sandbox run with no credentials.

## Test evidence (2026-12-20)

- Unit: shared 58, channels 73, all of `pnpm test` green; `pnpm lint`, `pnpm typecheck`, `pnpm ui:audit` (0 errors).
- Integration: API 178/178 (incl. 9 new window/template tests and the isolation fixture), worker 33/33 (5 new template tests), db 32/32.
- Browser: 100/100 (7 new in `thread.browser.test.tsx`).
- e2e: `app.spec.ts` 12/12 in chromium-desktop, including the closed-window composer axe check in light and dark.
- Sandbox (`pnpm sandbox`, no credentials): a closed WhatsApp chat shows the picker and no reply box; the API refuses free text with 409; a template with two variables reaches the fake Meta with its body parameters and turns delivered; a `template_status` webhook from the simulator (`POST /api/template-status`) approves a pending template; a customer reply brings the reply box back live with "24 h left".
- Template sync on connect already existed (M1-16, `channels.service.ts`); this ticket adds sync on `message_template_status_update`.
