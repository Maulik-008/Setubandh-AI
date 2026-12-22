# M1-32 Legal pages, data deletion and export

Status: done (legal review, real operator details and Meta calling the real callback are pending)

References:
- plan §4.1 (data export and deletion on request in MVP 1), §4.7 (launch must-haves: legal pages, consent, Meta data deletion callback), §9 ticket M1-32, §12 launch checklist
- requirements §5.5 (export ZIP of CSV + JSON, deletion, Meta callback by app-scoped ID, nightly retention), §14.4 (privacy and compliance, retention), §10.10 (Meta), P10-01, P10-06
- `docs/specs/m1-31-beta-limits-signup-mode/spec.md` (`historyMonths` entitlement, admin audit with reason)

## Scope

In:
- **Legal pages**:
  - Public pages in the web app: Terms of Service, Privacy Policy and Acceptable Use Policy. The Acceptable Use Policy includes the WhatsApp opt-in responsibility.
  - A data deletion instructions and status page.
- **Consent at signup:**
  - A required checkbox. The accepted legal version, the time and the user are stored on the user and on the workspace.
  - A workspace created later records its creator's acceptance of the current version.
- **Meta data deletion callback:** `POST /webhooks/meta/data-deletion` parses Meta's `signed_request` and answers `{ url, confirmation_code }`. A public status endpoint and page show the request's state. The worker deletes the person's data idempotently.
- **Admin scripts:**
  - `pnpm admin:export-workspace` writes a ZIP of CSV and JSON with one workspace's contacts, conversations, messages and notes.
  - `pnpm admin:delete-workspace` deletes a workspace, its rows and its stored files.
  - Both are audited with the admin and a reason.
- **Nightly retention job:**
  - Deletes messages, attachments and their stored media older than the workspace's `historyMonths` entitlement (12 for beta).
  - Clears the preview of conversations whose last activity is older than that.

Out (later tickets or not in the MVP 1 plan):
- Self-serve export and deletion in Settings (M3; MVP 1 is "Owner requests by email").
- DPA page and sub-processor list (requirements §14.4; not in plan §4.7). Noted as an open item.
- Leads and orders (they do not exist in MVP 1).

## Design

### Legal content and version (`packages/shared/src/legal.ts`)
- `LEGAL_VERSION = '2026-12-21'`, bumped whenever the text changes.
- `LEGAL_PAGES`: slug, title and path for `terms`, `privacy`, `acceptable-use`.
- The text lives in the web app (`src/pages/legal/content.ts`), written in plain English with headings.
- Values the owner must supply come from server config, served by the public `GET /v1/legal` (`legalInfoResponseSchema`):
  - legal entity name: `LEGAL_ENTITY`
  - contact email: `LEGAL_EMAIL`
  - grievance officer under the DPDP Act: `LEGAL_GRIEVANCE_OFFICER`
- They are required by `packages/env`, so the API does not start without them and an empty placeholder cannot ship. The sandbox and tests set them. (Server config, not `VITE_` build values: one image serves every environment and the CI build needs no legal values.)
- **The text is a draft that needs legal review before launch.** It is stated here and in the launch checklist, not on the page.

### Data (migrations 0029 and 0030)
- `users`: `terms_version text`, `terms_accepted_at timestamptz`.
- `tenants`: `terms_version text`, `terms_accepted_at timestamptz`, `terms_accepted_by uuid` → users (on delete set null).
- New platform table `data_deletion_requests` (migration 0030, which also allows `webhook_events.error = 'scrubbed'`):

  | Column | Notes |
  |---|---|
  | `id` | |
  | `confirmation_code` | unique; 12 characters from the invite-code alphabet |
  | `scoped_id` | text, nullable: the ID Meta sent, cleared when processing completes |
  | `scoped_id_hash` | sha256, kept |
  | `status` | `pending`, `completed` |
  | `contacts_deleted` | int |
  | `created_at` | |
  | `completed_at` | |

  - It is not a tenant table, because one request spans workspaces.
  - Indexed on `status, created_at`.
- `PLATFORM_AUDIT_ACTIONS` gains `tenant.export` and `tenant.delete`.

### Signup and workspace creation
- `signupRequestSchema.acceptedTerms`: `z.literal(true)`, with the message "Accept the Terms, Privacy Policy and Acceptable Use Policy to create an account."
- `createAccount` stores `LEGAL_VERSION` and the time on the user and the tenant.
- `createWorkspace` stores the creator's acceptance on the new tenant: the current version and time, `terms_accepted_by` the creator. The create-workspace dialog says "Creating a workspace means you accept the Terms, Privacy Policy and Acceptable Use Policy" with links.
- Web signup: an Astryx `CheckboxInput` with links to the three pages, opening in a new tab. It is checked on submit, and the error shows under it.

### Meta data deletion (API `modules/webhooks`, already platform scope)
- `POST /webhooks/meta/data-deletion`:
  - It is `@Public` and unversioned (added to `UNVERSIONED_ROUTES`), next to the webhook so the hooks host serves it.
  - It accepts `application/x-www-form-urlencoded` (Nest's Fastify adapter already parses it) and JSON, and reads `signed_request`.
- `parseSignedRequest(value, secret)` in `packages/channels/src/meta/signature.ts`:
  - Splits `sig.payload` and decodes both from base64url.
  - Checks `algorithm === 'HMAC-SHA256'` and compares HMAC-SHA256(payload, app secret) in constant time.
  - Returns `{ userId, issuedAt }` or null.
  - A bad or missing request answers 422 `VALIDATION_FAILED` and stores nothing.
- Valid request:
  - Insert a `data_deletion_requests` row and add `platform.data-deletion` `{ requestId }` to the platform queue (rule 6: verify, store, enqueue).
  - Answer `200 { url: APP_URL + '/data-deletion?code=CODE', confirmation_code: CODE }`.
  - A repeated request for the same ID while one is pending returns the pending request's code.
- `GET /v1/data-deletion/:code`: `@Public`, rate limited like the auth routes, read by the web status page. Answers `{ confirmationCode, status, requestedAt, completedAt }` or 404 `NOT_FOUND`.
- Logs never contain the ID or the signed request.

### Worker `platform.data-deletion` (`modules/platform/data-deletion.service.ts`)
1. Load the request; if completed, stop (idempotent).
2. Find the workspaces with a Messenger or Instagram route (`channel_routes`, platform).
3. In each workspace, with `withTenant`, find identities on `messenger`/`instagram` channels whose `external_id` is the ID.
4. For each matching contact:
   - Collect the conversations, the messages' attachment storage keys and the message ids.
   - Delete the stored objects.
   - Delete the `attachments`, the `message_external_ids`, and the `notifications` whose `data.conversationId` is one of the conversations.
   - Delete the contact. The cascade removes identities, conversations, messages and notes.
5. Scrub stored webhook payloads that contain the ID: `payload = {"scrubbed": true}`, `error = 'scrubbed'`, for `page` and `instagram` events only. `webhook_events` allows UPDATE for the app role.
6. Mark the request completed with the count, and clear `scoped_id`.
7. Write a tenant `audit_logs` entry `contact.deleted_by_request` per workspace, without the ID.
- WhatsApp numbers are not app-scoped IDs, so they are never matched. A WhatsApp customer's deletion goes through the workspace owner.
- Meta's ID for a person who used Facebook Login is app-scoped and is not stored anywhere in Orbit, so for those people nothing matches. The request still completes with 0. This is stated on the instructions page.

### Export and deletion scripts (API `modules/platform-admin`, CLI in `src/cli`)
- `pnpm admin:export-workspace --tenant <id> --admin <email> --reason "<text>" [--out <file>]`:
  - Reads through `withTenant` (app role).
  - Writes a ZIP with `contacts`, `contact_identities`, `conversations`, `messages`, `notes` as both `.csv` (RFC 4180, header row, JSON cells for objects) and `.json`, plus `manifest.json` (workspace id, name, legal version, exported at, row counts).
  - Media files are not included; the messages list attachments by filename and kind.
  - `fflate` (MIT, no dependencies) builds the ZIP.
  - The default output is `./export-<slug>-<date>.zip`.
  - Audit `tenant.export`.
- `pnpm admin:delete-workspace --tenant <id> --confirm <slug> --admin <email> --reason "<text>"`:
  - Refuses when the slug does not match.
  - Uses `DATABASE_ADMIN_URL`, because tenant audit logs cannot be deleted by the app role.
  - Deletes every stored object under `tenants/{id}/` (list and batch delete), then deletes the `tenants` row. Every tenant table and every platform table with a `tenant_id` foreign key cascades.
  - `platform_audit_logs` has no foreign key on purpose, so the history and the new `tenant.delete` entry (target the tenant id) survive.
  - User accounts stay, because they may belong to other workspaces. Their memberships go.
- Both scripts refuse an unknown admin email, a missing reason or an unknown workspace, with a plain message and exit 1.

### Retention (worker)
- `platform.retention` runs daily at 01:47 UTC and fans out `retention.tenant` `{ tenantId }` for each workspace (a deleted workspace has no row).
- Per workspace:
  - The months come from the plan plus an active `historyMonths` override (the same rule as M1-31).
  - In batches of 500, with `withTenant`, it deletes attachments (stored object first) and `message_external_ids` older than the cutoff by `message_created_at`, then messages older than the cutoff by `created_at`.
  - It clears `last_message_preview` on conversations whose `last_activity_at` is older than the cutoff.
- The job is idempotent: a rerun finds nothing.
- The worker's `ObjectStorage` gains `delete(keys)`; the API's `StorageService` gains `deletePrefix(tenantId)` for the deletion script.

### Web
- **Routes:**
  - Public pages under a new `LegalLayout` (brand header, colour mode toggle, `max-w-2xl` reading column): `/legal/terms`, `/legal/privacy`, `/legal/acceptable-use`, `/data-deletion`.
  - They work signed in or out.
  - Each page shows the version date.
  - The footer of the auth card and of the app's account menu links to them.
- **`/data-deletion`:**
  - Explains how to remove an app connection in Facebook settings, what Orbit deletes, and how to write to the contact email.
  - With `?code=` it reads the status and shows "Received" or "Deleted", with dates. An unknown code says so.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Data deletion callback returns a confirmation code and the status URL works (plan M1-32) | Channels unit: `parseSignedRequest` accepts a valid request and refuses a wrong signature, a wrong algorithm and malformed input. API int: a valid form-encoded `signed_request` answers 200 with `url` and `confirmation_code`, stores a pending row and queues one job. A bad signature answers 422 and stores nothing. A repeat while pending returns the same code. `GET /v1/data-deletion/:code` shows pending, then completed; an unknown code answers 404. Worker int: the job deletes the matching Messenger and Instagram contacts in two workspaces with conversations, messages, notes, attachments (and their objects), external ids and notifications. A WhatsApp identity with the same external id and every other contact are left untouched. It scrubs webhook payloads holding the ID, completes with the count and clears `scoped_id`, and a rerun changes nothing. Browser (web): the status page shows Received and Deleted and the unknown-code state. |
| Export contains contacts, conversations and messages of one workspace only (plan M1-32) | API int: with two workspaces seeded, the export ZIP for one holds CSV and JSON for contacts, identities, conversations, messages and notes with exactly that workspace's rows (ids checked against the other workspace), a manifest with the counts and correct CSV escaping (comma, quote, newline). It writes `tenant.export` with the reason. An unknown admin, missing reason or unknown workspace is refused. |
| Deleted tenant leaves no rows outside billing tables (P10-01) | API int (admin URL): delete-workspace refuses a wrong slug. On success, no table with a `tenant_id` column has a row for the workspace (checked over the catalogue, partitions through their parents, except `platform_audit_logs`), the tenants row is gone, the other workspace is untouched, every stored object under the prefix is deleted (SeaweedFS), and `tenant.delete` is in `platform_audit_logs`. |
| Legal pages live and accepted version stored per tenant (P10-06) | API int: signup without `acceptedTerms` answers 422 with the message. Signup stores `LEGAL_VERSION` on the user and the tenant. A second workspace records its creator's acceptance. Browser (web): the signup checkbox error and the links; each legal page renders its title and version; the create-workspace dialog line. e2e: axe on the three legal pages and the data deletion page in both modes at 375 and 1280. |
| Nightly retention (plan M1-32) | Worker int: messages, attachments (and objects) and external ids older than 12 months are deleted and newer ones stay. An active override of 3 months keeps a 3-month-old message, 0 counts as 1 month, an expired override falls back to the plan. More than one batch is deleted. Previews of stale conversations are cleared. Other workspaces are unaffected. A rerun deletes nothing. The fan-out queues one job per workspace with the day in the job id. |

## Decisions
- **Operator details are server config** (`LEGAL_ENTITY`, `LEGAL_EMAIL`, `LEGAL_GRIEVANCE_OFFICER`, served by `GET /v1/legal`), not `VITE_` build values: one image serves every environment and the CI build needs no legal values. `packages/env` requires them, so the API does not start with them missing. Existing local `.env` files need the three names (`pnpm env:check` lists them).
- **Callback path** `POST /webhooks/meta/data-deletion`, next to the webhook, so the hooks host forwards it; the status is `GET /v1/data-deletion/:code` for the web page. A refused request answers 422 `VALIDATION_FAILED`, the app's code for invalid input.
- **The table came in migration 0030** (0029 was already generated for consent); 0030 also lets `webhook_events.error` be `scrubbed`.
- **Scrubbing** replaces the payload of stored `page` and `instagram` deliveries whose text contains the ID as a quoted JSON string, so a longer ID that contains it is not touched.
- **Export columns** are the Drizzle column names (camelCase); `attachments` is listed by name, kind and size without storage keys or Meta media ids. Media files are not in the ZIP.
- **Deletion also removes `webhook_events`** rows of the workspace: they have no foreign key (they can arrive unrouted), and they hold customer messages.
- **Retention floor of 1 month**: a plan or override of 0 would empty a live inbox, so it counts as 1.
- **Signed-out e2e mocks the public endpoints** (`mockPublicApi`): before this, the legal pages were checked by axe with their error state. The signup mode endpoint moved there too.

## Evidence
- Unit: `packages/channels/test/signed-request.test.ts` (3 tests); API unit suite 49.
- API integration: `data-deletion.int.test.ts` (7), `workspace-export-delete.int.test.ts` (4), consent cases in `auth.int.test.ts` and `workspaces.int.test.ts`; full suite 298 passed.
- Worker integration: `data-deletion.int.test.ts` (2), `retention.int.test.ts` (4); full suite 78 passed.
- Browser (web): `src/pages/legal/legal.browser.test.tsx` (9), signup consent in `auth.browser.test.tsx`, create-workspace line in `shell.browser.test.tsx`; full suite 167 passed.
- e2e: the three legal pages and `/data-deletion` (with and without a code) axe clean in both modes at 375 and 1280 px, now with real content (the signed-out mocks serve the public endpoints).
- Sandbox, end to end: a signed `signed_request` for a Messenger customer of Demo Boutique answered a code and URL; the worker deleted the contact, its conversation and 6 messages, scrubbed the 5 stored payloads naming the ID, completed the request with `scoped_id` cleared and wrote `contact.deleted_by_request`; the ID never appeared in the logs; a forged request got 422; the status page showed "Deleted on December 21, 2026" and an unknown code showed the not-found notice. `admin:export-workspace` exported Demo Boutique (5,020 contacts, 5,074 messages) and refused a missing reason; `admin:delete-workspace` refused a wrong slug, then deleted a test workspace with `tenant.delete` audited. The retention schedule is registered for 01:47 UTC and a manual fan-out ran one job per workspace.

## Not verifiable here
- Meta calling the real callback URL from the app dashboard (needs the Meta app; staging check with M1-36 App Review).
- Legal review of the text and the owner's entity, contact email and grievance officer (launch checklist).
- Running the scripts against production data and R2 (M1-33/M1-34 deployment).
