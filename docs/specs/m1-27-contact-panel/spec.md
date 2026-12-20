# M1-27: Contact panel

Status: in progress

References:
- plan §4.4 "Contact panel", §4.4 layout (300 px rail at 2xl, drawer below), §9 ticket M1-27
- requirements FR-CON-01, FR-CON-02 (subset: name, phone, tags), FR-INBOX-48, §6.2 (`contacts.edit`), §13.5
- builds on M1-18 (contacts and identities, `name_edited`), M1-20 (list), M1-21 (thread header), M1-25 (Instagram username, Messenger profile name)

## Problem Statement

An agent answering a customer cannot see who the customer is beyond the name in the header. They cannot see:
- how the customer reached the business on each channel
- when the customer first wrote
- the customer's earlier conversations

They also cannot fix a wrong or missing name, or tag the customer.

## Scope

In:
- **Panel.** The panel shows:
  - the name, which can be edited
  - each identity with its channel badge: the WhatsApp number, the Instagram `@username`, or the Messenger profile name
  - tags, as free text
  - first seen: when the contact was created
  - the same contact's conversations on any channel, newest first, linking to each. The open conversation is marked.
- **Edit.** Name and tags are saved with `PATCH /v1/contacts/:id` (`contacts.edit`).
  - Saving a name sets `name_edited`, so a later WhatsApp profile name no longer overwrites it.
  - The list row and the thread header update live, in this tab and in every teammate's tab that can see one of the contact's conversations.
- **Layout.** From 2xl (1536 px) the panel is a 300 px third column. Below that, a "Contact details" button in the thread header opens it in a Drawer from the end edge.
- **Visibility.** A member sees a contact only through a conversation they may see (the M1-20 rule). Otherwise the contact answers 404. The conversation list in the panel holds only conversations the member may see.

Out (plan §3 or later tickets):
- the Contacts page, CSV, merge, custom fields, email, city and language (M3 and M6)
- leads and orders (MVP 2+)
- tag filters in the list
- matching a contact across channels: a contact is "the same" only when identifiers match exactly (merge is M6)

## Design

### Shared (`packages/shared/src/contacts.ts`)

- `CONTACT_NAME_MAX = 120`, `CONTACT_TAG_MAX = 32`, `CONTACT_TAGS_MAX = 20`, `CONTACT_CONVERSATIONS_MAX = 20`.
- `contactParamsSchema` `{ id: uuid }`.
- `updateContactRequestSchema`, strict:
  - `name?`: trimmed, 1 to 120 characters
  - `tags?`: up to 20, each trimmed, 1 to 32 characters, with case-insensitive duplicates dropped (the first spelling stays)
  - at least one of the two is required
- `contactResponseSchema`:
  - `id`, `name`, `phone` (nullable), `tags`, `firstSeenAt`
  - `identities[]` `{ channelType, channelName, value }`, where `value` is the number, `@username` or profile name, and nullable
  - `conversations[]` `{ id, status, channel { id, type, name }, lastActivityAt, lastMessagePreview }`

### API

- New module `apps/api/src/modules/contacts/{controller,service,repository}.ts`, as named in requirements §4.3.
- Visibility comes through the inbox module's public `InboxAccessService`. It gains two methods:
  - `contactConversations(viewer, contactId)`: the visible ones, newest first, at most 20
  - `contactConversationIds(tenantId, contactId)`: for the events
- `GET /v1/contacts/:id` (`@RequirePermission()`): 404 when the contact is missing or none of its conversations is visible.
- `PATCH /v1/contacts/:id` (`contacts.edit`):
  - The same visibility check applies.
  - It updates the name (setting `name_edited`) and/or the tags and returns the contact.
  - After the commit it publishes `conversation.changed` for each of the contact's conversations, at most 200, newest first. That reuses the existing audience rules, so no new event type exposes contact ids to members who cannot see them.
  - The log line names the contact id and which fields changed, never the values (rule 7).
- OpenAPI routes; both paths join `CROSS_TENANT_FIXTURES`.

No migration: `contacts` already has `name`, `tags`, `name_edited` and `created_at`, and conversations have `(tenant_id, contact_id)` indexed.

### Web

- `api/contacts.ts`:
  - `useContact(contactId)` with key `[ws, 'conversations', 'contact', id]`, so every inbox event refreshes it
  - `useUpdateContact()` invalidates `[ws, 'conversations']`
- `pages/app/inbox/contact/ContactPanel.tsx`:
  - Avatar and name. **Edit name** shows a TextInput with Save and Cancel; errors are shown on submit. Without `contacts.edit` the name is plain text.
  - Identities as `MetadataList` rows, each with its channel badge.
  - First seen.
  - Tags: a `Tokenizer` with `hasCreate`, saved on change; read-only tokens without the permission.
  - Conversations as a list of links, with the current one marked `aria-current`.
  - Loading, error with retry, and 404 states.
- `InboxPage` adds the `2xl` third column (an `aside` labelled "Contact details") when a conversation is open. `ConversationPane` adds the header button (`2xl:hidden`) that opens the Drawer.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Editing the name updates the list and thread header live (plan M1-27) | API int: PATCH saves the name, sets `name_edited`, publishes `conversation.changed` for each of the contact's conversations; the list and conversation reads return the new name. Worker int: a later WhatsApp profile name does not overwrite an edited one (existing M1-18 test kept). Browser: saving the name refreshes the header and the list row; a `conversation.updated` event refreshes the panel. Sandbox: two tabs, rename in one, the other updates. |
| Panel shows identities, tags, first seen, past conversations (plan §4.4, FR-INBOX-48) | API int: GET returns each identity's value (number, `@username`, profile name), tags, first seen and conversations newest first; an Agent sees only conversations visible to them; a contact with no visible conversation is 404; another workspace's contact is 404; an Agent can edit (has `contacts.edit`); validation (empty name, long tag, duplicate tags, unknown field) answers 422. Browser: the panel states, tags add and remove, the current conversation marked, the drawer below 2xl and the rail at 2xl, axe in both modes. |

Also:
- isolation: both paths in the cross-tenant fixtures
- the sandbox flow with screenshots in light, dark, 375 px and 1600 px

## Not verifiable here

Nothing in this ticket depends on Meta: the profile data it shows was stored by M1-18 and M1-25.
