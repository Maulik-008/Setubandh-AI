# M1-25: Messenger and Instagram adapters

Ticket: M1-25
Status: in progress
Plan: [docs/plan/01-mvp-1-unified-inbox.md §4.4 "Thread" (rendered inbound types), §9 week 6](../../plan/01-mvp-1-unified-inbox.md)
Requirements:
- P5-02 (Messenger adapter: parse, send, quick replies, echoes stored as "sent outside Orbit"; the generic template is not in the MVP 1 plan and stays out)
- P5-03 (Instagram adapter: DMs, story replies and mentions; the story reply shows the story context)
- §10.4 (webhook processing, events handled v1: Messenger and Instagram messages, postbacks, reads, deliveries, echoes; Instagram comments are M5), §10.5 (sending, error mapping), §10.6 (windows)

## Problem Statement

M1-24 connects Pages and Instagram accounts, and their webhooks reach the workspace, but nothing reads them: the worker only parses WhatsApp. Customers who write on Messenger or Instagram never appear in the inbox, and the team cannot reply to them.

## Scope

In:
- `parseMessengerWebhook` and `parseInstagramWebhook` in `packages/channels`: pure, never throw, a bad part becomes a `parse_error`, like WhatsApp.
- Rendered inbound types (plan §4.4):
  - Messenger: text, image, video, audio, file, quick reply, postback, reaction.
  - Instagram: text, image, video, audio, story reply (with a story preview link), story mention, reaction, shared post.
  - Anything else becomes `unsupported`, shown as "Message type not supported, open Messenger" (or Instagram).
- Echoes: a message the Page sent from Meta's own inbox (Meta Business Suite, the Instagram app) is stored as outbound with sender `outside` and shown labelled "Sent outside Orbit". An echo of a message this app sent is skipped (its `app_id` is ours).
- Deliveries and reads:
  - A Messenger delivery moves the listed messages to `delivered`.
  - A Messenger read watermark moves every earlier outbound message in that conversation to `read`.
  - An Instagram read moves its message to `read`.
- Contact names: the webhook carries only the customer's page-scoped id. The first time a sender is seen, the worker asks Graph for the profile with the Page token: Messenger `name`, Instagram `name` and `username`. If the lookup fails, the contact is still created, named "Messenger customer" or "Instagram customer", and the next message tries again.
- Sending:
  - `MetaMessagingSender` sends text, and image, video, audio or file through `POST /{page-id}/messages` with the Page token, `messaging_type: RESPONSE`.
  - Media goes as a presigned object-storage URL (requirements §10.5), valid 15 minutes.
  - Instagram accepts no files: the API refuses a document reply on Instagram with a plain message.
  - The send error table covers the common codes: outside the window, person unavailable, rate limits, token invalid. Its `needs_attention` entries are acted on in M1-26.
- Inbound media is downloaded from the CDN URL in the webhook (no Graph lookup), with the same size limit, and stored like WhatsApp media.
- Fixtures in `packages/testing/fixtures/meta/{messenger,instagram}` for every listed type, an echo, a delivery and a read.
- Sandbox: the fake Meta can send a customer message to the connected Page or Instagram account, receives replies, and sends an echo.

Out:
- The generic template, comments and private replies (M5).
- `HUMAN_AGENT` tag sends (P1).
- Channel health flips on send errors (M1-26 uses the table's `channelState`).
- The contact panel (M1-27).

## Design

### Normalised events

`packages/shared/src/messaging.ts` adds `messagingEventSchema` with `channel: 'messenger' | 'instagram'` and `assetId`: the Page id, or the Instagram account id (the webhook `entry.id`, which is the channel's `external_id`). Kinds:
- `message`: `externalId` (mid), `from` (the customer's PSID/IGSID), `timestamp`, `replyToExternalId`, `content`.
- `echo`: the same, with `to` (the customer) and `appId` (null when sent from Meta's inbox).
- `delivery`: `customer`, `externalIds[]`, `watermark`.
- `read`: `customer`, `externalId` (Instagram), `watermark` (Messenger).
- `parse_error`.

WhatsApp keeps its own union. New content types join `normalisedContentSchema`:
- `story_reply {text, storyUrl, storyId}`
- `story_mention {storyUrl}`
- `shared_post {url, title}`

Mapping onto existing types:
- Messenger quick replies and postbacks become the existing `button {text, payload}` ("Tapped").
- A file becomes `document`.
- Media refs carry the CDN URL as `media.id`; the media job branches on channel type.

### Database

Migration 0023 adds `outside` to the `messages.sender_type` check. No new table.

### Worker

`meta.event` picks the parser by the payload's `object`. For `page` and `instagram`:
1. It resolves the channel by type and `external_id`.
2. It looks up profiles for unseen senders before the transaction. At most 10 lookups per event, each with a 5-second timeout.
3. In one `withTenant` transaction it stores messages through the same `storeInbound` (contact identity by PSID/IGSID, no phone), echoes through `storeEcho`, and applies deliveries and reads. An echo opens no conversation if none exists for that customer.
4. Media jobs and events go out after the commit, as for WhatsApp.

`message.send` picks the sender by channel type.

### Web

`MessageContent` renders:
- story reply: the reply text under "Replied to your story" with a "View story" link, new tab
- story mention: "Mentioned you in their story", with the link
- shared post: "Shared a post", with a link

The message bubble's sender label reads "Sent outside Orbit" for `outside`. The unsupported notice names the channel. The list preview covers the new types. The composer already refuses closed windows on these channels (M1-22).

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Fixture tests for every listed type pass | channels unit: every Messenger and Instagram fixture parses to its expected event; every fixture has an expectation; malformed parts become `parse_error` and the rest still parse; sender and error-table unit tests |
| A reply typed in Meta Business Suite appears in Orbit labelled "Sent outside Orbit" | worker int: a Messenger echo with no `app_id` is stored outbound with sender `outside` in the customer's conversation, and an echo with our app id is skipped; browser: the bubble reads "Sent outside Orbit". Sandbox: the fake Meta's "echo" button. **Real Meta pending (needs the Meta app, M1-08).** |
| The story reply shows the story context in the thread (P5-03) | worker int: an Instagram story reply is stored with its story URL; browser: "Replied to your story" with a "View story" link |
| Inbound Messenger and Instagram messages reach the inbox, with names | worker int: a Messenger text creates the contact named from the profile lookup, opens a conversation on the `messenger` channel with the window set; an Instagram message stores `username`; a failed lookup still stores the message with the fallback name; a redelivery is a no-op; deliveries and reads move statuses; media gets a download job and the CDN download stores it |
| Agents reply on Messenger and Instagram | worker int (fake Graph): a text and an image reply go to `/{page-id}/messages` with the Page token and the customer's id, are marked `sent` with the returned mid; an error maps to plain words. API int: a document reply on Instagram answers 422 |

Also:
- isolation: no new tables or path ids
- the sandbox flow, with screenshots looked at in light, dark and at 375 px

## Not verifiable here

Real Messenger and Instagram deliveries need the Meta app and test assets (M1-08). Meta's payload shapes are taken from its documentation; real recordings join the fixtures when the app exists (`docs/guides/meta-dev-setup.md` §6a).
