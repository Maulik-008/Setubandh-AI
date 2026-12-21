# M1-31 Beta limits and signup mode

Status: done (pilot invite codes are handed out in M1-35)

References:
- plan §4.1 (signup mode), §4.2 "Beta limits", §4.6 (Tenant detail: beta limit overrides; Signup screen), §6.2 (platform tables `plans`, `entitlement_overrides`, `system_settings`, `invite_codes`), §6.3 (`POST /admin/tenants/:id/limits`, `GET/PUT /admin/signup`, CRUD `/admin/invite-codes`), §6.5 (entitlements read from `plans` + `entitlement_overrides`), §9 ticket M1-31
- requirements §5.4 (effective entitlements cached 60 s), §8.4 (enforcement: seats and channels), §11.2 (`plans`, `entitlement_overrides`, `system_settings`), P8-01 (subset)
- `docs/specs/m1-30-admin-lite/spec.md` (admin realm, permissions, audit with reason)

## Scope

In this ticket:
- **The `beta` plan row:** limits from plan §4.2 in `plans.limits`. Every tenant points at it.
- **Entitlements service:** a tenant's effective limits are the plan's limits with the tenant's unexpired overrides applied, cached in Valkey for 60 seconds.
- **Enforcement:**
  - Channels: WhatsApp numbers, Facebook Pages and Instagram accounts. This replaces the `BETA_CHANNEL_LIMITS` constant.
  - Members: invitations and accepting them. This limit was not enforced before.
- **Limits in the web app:** `GET /v1/workspace/limits` returns limits and usage.
  - Settings › Channels and Settings › Members show them.
  - Connect and Invite are disabled at the limit, with the reason (requirements §8.4).
- **Admin overrides per tenant:** on the Tenant detail screen, with a reason and an optional expiry.
- **Signup mode:** `open` or `invite_code`, kept in `system_settings`.
  - The default is `invite_code`, for the private pilot (plan §4.1).
  - Invite codes are created and revoked in Admin lite.
  - Signup with a valid code uses one use of it.

Not in this ticket:
- Plans, prices, add-ons, lock badges, usage meters (M3, P8-01).
- `usage_counters` and `ai_replies_per_month` (MVP 2).
- The 12-month retention job. M1-32 reads `historyMonths` from this service; this ticket stores it and shows it.
- Workspaces per user. That is a per-user cap (`MAX_OWNED_WORKSPACES = 3`, plan §4.1), not a workspace limit, so it stays a constant.
- Attachment size. Meta enforces it per type; it is not a workspace limit.

## Design

### Data (migration 0028, platform scope, no RLS)

**`plans`**
- Columns:
  - `id`
  - `code text unique`
  - `name`
  - `is_public bool default false`
  - `sort int`
  - `limits jsonb`
  - `features jsonb default '{}'`
  - `version int default 1`
  - timestamps
- Seeded with one row: `code = 'beta'`, name *Beta*, limits `{ "members": 5, "whatsapp": 1, "messenger": 2, "instagram": 2, "historyMonths": 12 }`.

**`tenants.plan_id`**
- Existing column.
- Backfilled to the beta plan and given a foreign key.
- New tenants get it at creation: signup and new workspace both look up `beta`.
- When it is null, the service falls back to `beta`.

**`entitlement_overrides`**
- Columns:
  - `tenant_id` (foreign key)
  - `key text` (checked against the limit keys)
  - `value int` (≥ 0)
  - `reason text`
  - `expires_at` (null means no expiry)
  - `created_by` (the admin)
  - timestamps
- Primary key: `(tenant_id, key)`.
- Integer values only, because every MVP 1 limit is a count.

**`system_settings`**
- Columns:
  - `key text` (primary key)
  - `value jsonb`
  - `updated_by` (admin id, null for the seed)
  - `updated_at`
- Seeded with `signup_mode = "invite_code"`.

**`invite_codes`**
- Columns:
  - `id`
  - `code_hash text unique`: SHA-256 of the code. The code is shown once, at creation.
  - `hint`: the last 4 characters, for the list.
  - `label`: who it is for.
  - `max_uses int` (1 to 100, default 1)
  - `used_count int default 0`
  - `expires_at` (null means no expiry)
  - `revoked_at`
  - `created_by`
  - timestamps
- Codes:
  - Codes are 12 characters from an unambiguous alphabet (no 0/O/1/I), grouped `XXXX-XXXX-XXXX`.
  - Matching ignores case and dashes.

### Shared (`packages/shared/src/limits.ts`)
- `LIMIT_KEYS = ['members', 'whatsapp', 'messenger', 'instagram', 'historyMonths']`, `limitsSchema`, `LIMIT_LABELS` (English, for admin and messages).
- `workspaceLimitsResponseSchema`: `{ limits, usage: { members, whatsapp, messenger, instagram } }`.
- Admin schemas:
  - `adminTenantLimitsSchema`: per key, `plan`, `override` (`value`, `reason`, `expiresAt`) or null, and `effective`.
  - `adminSetLimitsRequestSchema`: `{ limits: Partial<Record<key, int | null>>, expiresAt?, reason }`. Null removes the override.
  - `signupModeSchema`.
  - `adminSignupSettingsSchema`.
  - `createInviteCodeRequestSchema`.
  - `inviteCodeSchema`.
- `signupRequestSchema` gets an optional `inviteCode`.
- `signupConfigResponseSchema` `{ mode }`.
- `BETA_CHANNEL_LIMITS` is removed: the database is the source.

### API
**`modules/billing`** (platform scope, already allowed by the lint rule): `EntitlementsService`.
- `limits(tenantId)`:
  1. Read the Valkey key `entitlements:{tenantId}` (60 s TTL).
  2. If it is missing, read the plan and the unexpired overrides through `db.platform`.
  3. Merge them and store the result.
- `invalidate(tenantId)` deletes the key. Admin writes call it, so the change applies at once. The TTL bounds staleness on other paths, such as an override expiring.
- `overview(tenantId)` returns the plan value, override and effective value per key, for admin.
- `setOverrides(...)` runs in a transaction that upserts or deletes the overrides.

**Channels:** `channels.service` and `facebook-connect.service` take the limits from `EntitlementsService.limits()`. The repository's in-transaction re-checks are unchanged; they receive the limits as before.

**Members (tenancy):**
- Invite:
  - In a transaction, the tenant row is locked.
  - Count active memberships plus open invitations, not counting an open invitation to the same email (it is replaced).
  - At or above `members`, refuse with 409 `PLAN_LIMIT_REACHED`: "Your plan allows 5 members per workspace during the beta, counting pending invitations. Remove a member or revoke an invitation first, or contact us to raise the limit."
- Accept:
  - In the accept transaction, the tenant row is locked.
  - Active memberships at or above `members` refuse with 409 `PLAN_LIMIT_REACHED`: "This workspace is full. Ask its owner to make room, then open the link again."
  - The invite is left unused.
  - Existing members are never removed (requirements §8.4).

**`GET /v1/workspace/limits`** (`@RequirePermission()`, any member): limits and usage.
- Channel usage counts every status but disconnected.
- Member usage is active members plus open invitations.

**Signup:**
- `GET /v1/auth/signup-config` (public) returns `{ mode }`.
- In `invite_code` mode, signup without a usable code is refused with 403 `INVITE_CODE_REQUIRED`: "Signup is by invitation during the private beta. Enter the invite code you were given." This is checked before the existing-email path, so the answer never shows whether an email has an account.
- The code is used up atomically, in the account-creation transaction: `used_count < max_uses`, not revoked, not expired. Two signups racing for the last use cannot both succeed.
- Signup for an email that already exists sends the usual email and does not use the code.
- In `open` mode a code is ignored.
- Accepting a workspace invitation is not signup, so it never needs a code.

**Admin** (`platform-admin`; new permissions `tenants.limits` and `signup.manage`, super admin only):
- `GET /admin/tenants/:id` adds `limits` (the overview).
- `POST /admin/tenants/:id/limits`:
  - Body `{ limits, expiresAt?, reason }`.
  - Audit `tenant.limits` with before and after.
  - Then `invalidate`.
- `GET /admin/signup` returns `{ mode, updatedAt }`.
- `PUT /admin/signup` (`signup.manage`): audit `signup.mode`.
- `GET /admin/invite-codes`:
  - Newest first, keyset cursor.
  - Each code shows hint, label, uses, expiry and state (`active`, `used_up`, `expired`, `revoked`).
- `POST /admin/invite-codes` creates codes and returns the plain code once. Audit `invite_code.created` records the hint, never the code.
- `POST /admin/invite-codes/:id/revoke` takes `{ reason }`. Audit `invite_code.revoked`.
- Every write takes a reason (`adminReasonSchema`) and writes `platform_audit_logs` with before, after, reason and IP.

### Web
- **Signup page:**
  - Reads `/auth/signup-config`.
  - In `invite_code` mode, it shows an *Invite code* field, prefilled from `?code=`.
  - A refused code shows the API message under the field.
  - Every string goes in `en.json`.
- **Settings › Channels:** reads the limits from `GET /workspace/limits` instead of the constant.
- **Settings › Members:**
  - Shows "3 of 5 members, counting pending invitations".
  - At the limit, Invite is disabled and the reason is shown.

### Admin app
- **Tenant detail › Limits:**
  - A table with columns Limit, Plan, Override (with reason and expiry) and Effective.
  - *Edit limits* opens a dialog: one number field per key (empty means use the plan), an optional expiry date and a reason.
- **Signup** (new nav item, `signup.manage`):
  - Mode radio (Open / Invite code), saved with a reason.
  - Invite codes table and *Create code* dialog (label, uses, optional expiry, reason). The new code is shown once with a copy button.
  - Revoke with a reason.

### Sandbox and tests
- The sandbox seeds the admin before the demo owner and sets `signup_mode` to `open` the first time, when the setting has never been changed by an admin. Developers can still sign up, and the mode can be switched in Admin lite.
- The API test harness (`bootAuthApi`) sets `signup_mode = open` after migrating, unless a test asks for `invite_code`.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Changing a limit in Admin lite applies within 60 seconds (plan M1-31) | API int: a second WhatsApp connect is refused, then an admin raises `whatsapp` to 2 and the next connect succeeds without waiting, because the cache is invalidated. A limit stored straight in the database (not through admin) applies after the clock passes 60 s and not before, which proves the 60 s cache. The member invite limit follows an override and stops after the override is removed. An expired override no longer applies. |
| With `invite_code` mode, signup without a valid code is refused with a clear message (plan M1-31) | API int: in `invite_code` mode, signup without a code, with a wrong code, a revoked code, an expired code and a used-up code each answer 403 `INVITE_CODE_REQUIRED` with the message. A valid code signs up and uses one use. Two parallel signups for the last use: one succeeds. An existing email does not use the code. In `open` mode no code is needed. Accepting an invitation needs no code. Browser (web): the signup page shows the code field in `invite_code` mode, prefills `?code=` and shows the refusal message. |
| Beta plan limits from plan §4.2 (plan M1-31) | API int: a new workspace gets 5 members, 1 WhatsApp number, 2 Pages, 2 Instagram accounts and 12 months. The 6th member (counting invitations) is refused. Accepting into a full workspace is refused and the invite is left unused. `GET /workspace/limits` returns usage. Isolation: one tenant's override does not change another's limits. |
| Every admin action is audited with reason (P9-03) | API int: limits, signup mode, invite code create and revoke each write one entry with before, after and reason; the plain code is never in the audit entry. A missing reason answers 422. Support and finance admins get 403 on every new write. |
| Screens | Browser (admin): limits table and edit dialog; signup mode switch; create code shows it once; revoke. Browser (web): members count and Invite disabled at the limit; channels page uses API limits. e2e: axe on the Signup screen and the tenant limits section in both modes. |

## Decisions made while building
- The admin limits dialog sends only the keys that change: a filled field sets an override, a cleared field that had one sends `null` (back to the plan). The optional end date applies to every key in that request and is the end of the picked day in the admin's time zone.
- Signup mode is changed in a dialog with the radio and the reason, so the reason is always asked; picking the current mode is refused on submit.
- The created code is shown in its own dialog with *Copy code* (Astryx `useClipboard`); the list shows only the last four characters.
- A Members page at its limit keeps the Invite button focusable with `aria-disabled` and a tooltip, and shows the reason as text too.
- The sandbox opens signup through `openSandboxSignup` (platform-admin module) only while `system_settings.updated_by` is null, i.e. no admin has chosen a mode yet.
- Accepting an invitation in a full workspace leaves the invitation unused, so the owner can free a seat and the same link still works.

## Evidence
- API integration: `apps/api/test/limits.int.test.ts` (13 tests including the sandbox opener) and the channels suite's admin raise test; full API integration suite green.
- Browser: web settings, channels and auth tests (158 in the web suite); admin `limits and signup (M1-31)` (5 tests, 17 in the admin suite).
- e2e: admin screens axe clean in both modes at 375 and 1280 px including Signup, plus the Edit limits and Create code dialogs.
- Sandbox, end to end: an admin raised WhatsApp to 2 (row in `entitlement_overrides`, audit `tenant.change_limits`); Members showed "2 of 5 members, counting pending invitations"; switching to invite code and creating a code returned an XXXX-XXXX-XXXX code that is in neither `invite_codes` nor the audit log; signup with a wrong code showed the refusal under the field; signup through `?code=` in lower case succeeded and the code turned *Used up*; clearing the override and reopening signup were both audited with reasons.

## Not verifiable here
- Pilot invite codes handed to real people (M1-35).
