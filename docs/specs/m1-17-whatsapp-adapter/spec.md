# M1-17: WhatsApp adapter

Ticket: M1-17
Status: ready-for-agent (plan approved 2026-12-01)
Plan: [docs/plan/01-mvp-1-unified-inbox.md §4.4, §9 week 3](../../plan/01-mvp-1-unified-inbox.md)
Requirements: §10.5 (sending, error mapping), §10.4 (events handled), Appendix A (normalised content), plan §4.4 (inbound types per channel).

## Problem Statement

WhatsApp sends many message shapes (text, media, location, contacts, reactions, button and list replies, and more), and it reports delivery separately. The inbox must show all of them the same way, whatever the channel. Sending must handle text, media and templates. When Meta refuses a send, the agent needs plain words and the next step, not a numeric code.

## Solution

A pure, well-tested adapter in `packages/channels/whatsapp` does two jobs:
- **Inbound:** it turns WhatsApp webhook payloads into normalised events.
- **Outbound:** it turns our send requests into Graph API calls.

It has no database or queue code. The inbound pipeline (M1-18) and the composer (M1-21) call it.

## Decisions

**Inbound: `parseWhatsAppWebhook(payload) → NormalisedEvent[]`**
- **Messages.** One `message` event per `value.messages[]`, with:
  - `externalId`;
  - `from` (`wa_id`) and the profile name from `value.contacts[]`;
  - a timestamp;
  - `replyToExternalId` (from `context.id`);
  - normalised `content`.
- **Content types,** extending Appendix A where WhatsApp needs more:
  - `text`;
  - media: `image`, `video`, `audio` (with `voice: true` for voice notes), `document` (with filename), `sticker` (with `animated`). Each carries `media: { id, mime, sha256 }` and its caption. M1-18 downloads the media and swaps in an `attachmentId`;
  - `location` (latitude, longitude, name, address);
  - `contacts` (names and phone numbers);
  - `reaction` (emoji, `reactedToExternalId`; an empty emoji means removed);
  - `interactive_reply` (button and list replies, with `replyId` and `title`);
  - `button` (quick-reply buttons on templates);
  - `order` and `system` are recorded as `unsupported`, as are any unknown types;
  - `unsupported`: `{ type: 'unsupported', originalType }`, shown as "Message type not supported, open WhatsApp".
- **Statuses.** One `status` event per `value.statuses[]`: `externalId`, status (`sent`, `delivered`, `read`, `failed`), timestamp, recipient. For `failed`, it carries the mapped error (below).
- **Account events:** `message_template_status_update`, `phone_number_quality_update` and `account_update` become typed events with the fields we use (template name, language and new status; quality rating; restriction or ban).
- **Validation.** Every payload is validated with Zod schemas in `packages/shared`. A part that fails validation becomes a `parse_error` event, and the rest of the batch is still parsed. Nothing throws on Meta's data.

**Outbound: `WhatsAppSender` over the Graph client from M1-16**
- `sendText(to, text, { replyToExternalId? })`.
- `sendMedia(to, { kind, bytes, mime, filename?, caption? })`. It uploads the bytes to `POST /{phone-number-id}/media` (multipart) and sends by media id. The worker reads the bytes from object storage. This does not depend on Meta fetching a signed URL before it expires (developer decision, 2026-12-01).
- `sendTemplate(to, { name, language, variables })`. Body variables `{ "1": "Riya" }` become the template's `components` parameters.
- `markRead(externalMessageId)`.
- Each returns `{ externalId }` or throws a `ChannelSendError` with the mapped error.

**Error mapping: one table in `packages/channels`**

The messages below are drafts for your review.

| Meta code | Meaning | Message to the agent | Channel state | Retry |
|---|---|---|---|---|
| 131047 | Outside the 24-hour window | "More than 24 hours have passed since the customer's last message. Send an approved template instead." | unchanged | no (use a template) |
| 131026 | Message undeliverable | "WhatsApp could not deliver this message. The number may not use WhatsApp, or the customer has not accepted the latest terms." | unchanged | no |
| 131048 | Spam rate limit | "Too many messages were marked as spam or not delivered recently. Slow down and try again later." | unchanged | later |
| 131056 | Pair rate limit | "Too many messages to this customer in a short time. Wait a moment and try again." | unchanged | later |
| 130429 / 80007 / 4 | Throughput or rate limit | "WhatsApp is limiting how fast this number can send. The message will be retried." | unchanged | yes, with backoff |
| 132000 / 132001 / 132005 / 132007 / 132012 / 132015 / 132016 | Template problems (parameter count, missing, too long, policy, format, paused, disabled) | Specific text per code, e.g. "This template is paused by WhatsApp because of low quality. Choose another template." | unchanged | no |
| 190 | Access token invalid or expired | "The connection to WhatsApp has expired. An Owner or Admin needs to reconnect the channel." | **needs_attention** | no |
| Other codes | Unknown | "WhatsApp refused this message (error {code}). Try again, or contact support if it keeps happening." | unchanged | once |

Codes are kept in a typed table with a test per row. The channel state is acted on by the worker (M1-18 / M1-26).

**Fixtures:** `packages/testing/fixtures/meta/whatsapp/*.json`.
- One file per inbound type and status, written from Meta's documented examples for the current Graph version.
- When your real recordings from the Meta setup arrive, they replace or join these files. The tests stay the same.

## Tests

| AC | Test |
|---|---|
| Fixture test for every inbound type and status passes | A table test over every fixture: each parses to the expected normalised event. A guard test fails if a type in plan §4.4's WhatsApp list has no fixture. |
| Each mapped error produces the agreed message and the right channel state | A table test over the mapping: for each code, a send against the fake Graph server that returns that error gives a `ChannelSendError` with the agreed message, retry flag and channel state. |

Also covered:
- **Property tests:** random batches never throw, and the event count equals messages plus statuses.
- **Send-request shapes** checked against the fake Graph server: text with reply context, media upload then send, template components, mark-as-read.
- The 10-second timeout counts as retryable.

## Out of scope

- Storing messages, contacts and conversations, and downloading media (M1-18).
- The 24-hour window logic and the template picker UI (M1-22).
- Messenger and Instagram adapters (M1-25).
