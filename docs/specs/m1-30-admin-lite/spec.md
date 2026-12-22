# M1-30 Admin lite

Status: done (deployment at `admin.<domain>` pending, see "Not verifiable here")

References:
- plan §4.6 "Admin lite", §6 (`apps/admin`, API module `platform-admin`, platform tables), §7 (`/admin/*` endpoints), §9 ticket M1-30
- requirements §6.3 (platform roles), FR-ADM-02..04, 09, 10, 17, 18 (subsets, as P9-01, P9-03, P9-06 say)
- `packages/db/README.md` (platform scope, audit logs)

## Scope

In this ticket:
- **Admin realm:** a separate sign-in for platform admins, always with a TOTP code.
- **Tenants:** the list, the detail, an internal note, and Suspend / Unsuspend with a reason.
- **Webhooks:** the raw Meta events with their payloads, and Replay for one event or a range.
- **Channel health:** every channel that needs attention, across all tenants.
- **Audit:** every admin action, with its reason.

Left to M1-31 (it builds the entitlement service they edit):
- the Signup screen (signup mode, invite codes)
- beta limit overrides on the tenant detail

Not in MVP 1 (plan §3 "later"):
- impersonation, plans and billing, the Overview dashboard
- Bull Board, feature flags, system settings
- managing admins from the UI

Admins are created with a script (below).

## Design

### Admin realm (P9-01, FR-ADM-17)
- New platform table `platform_admins`:
  - columns: `id`, `email` (unique, lower-case), `name`, `password_hash` (argon2id, same as users), `role`, `totp_secret_enc` (sealed with `ENCRYPTION_KEY`, **not null**: no admin exists without TOTP), `totp_last_step`, `status` (`active` | `disabled`), `last_login_at`, timestamps
  - `role` is `super_admin`, `support` or `finance` (§6.3)
- New platform table `platform_admin_sessions`: `id`, `admin_id`, `token_hash` (HMAC like tenant refresh tokens), `expires_at` (12 hours from sign-in, absolute), `revoked_at`, `ip`, `user_agent`, `created_at`.
- `POST /admin/auth/login` with `{ email, password, code }`:
  - one step: the code is always required
  - per-account lockout and per-IP rate limit, reusing the tenant login's
  - wrong email, password or code all answer the same 401 `ADMIN_LOGIN_FAILED`
  - a used TOTP step cannot be replayed
  - writes `admin.login` to the platform audit log; a failed sign-in is logged as a warning with no secret (the audit log needs an admin id, and a failed attempt may name none)
- `POST /admin/auth/refresh`: rotates the session token, keeping the 12-hour cap.
- `POST /admin/auth/logout` revokes the session.
- `GET /admin/me` returns the signed-in admin.
- Tokens:
  - Access token: a JWT, 15 minutes, audience `setubandh-admin`. It is signed with a key derived from `JWT_ACCESS_SECRET` by HKDF (info `setubandh-admin-access`), so it shares no key with tenant tokens and needs no new variable.
  - Refresh cookie: `sb_admin_refresh`, httpOnly, `SameSite=Strict`, path `/admin/auth`.
- Guards:
  - The tenant `AuthGuard` skips `/admin` routes. Every admin controller is marked `@AdminRealm()`, and the global `AdminGuard` verifies admin tokens there.
  - Each guard verifies only its own audience and key: a tenant token on `/admin/*` and an admin token on `/v1/*` both answer 401. This is the ticket's first acceptance criterion.
- Permissions:
  - Every admin route declares `@AdminPermission(...)` from `ADMIN_PERMISSIONS` in `packages/shared` (§6.3): `tenants.view`, `tenants.suspend`, `tenants.note`, `webhooks.view`, `webhooks.replay`, `channels.view`, `audit.view`.
  - The route-access test fails on any `/admin` route without a declaration.
- `pnpm admin:create` (`apps/api/src/cli/admin-create.ts`, logic in `platform-admin/admin-create.ts`):
  - asks for an email, a name and a password (or takes them from flags), checked against the breached-password list
  - creates a super admin and prints the TOTP secret and `otpauth://` URL once
  - it refuses an email that already exists
- The sandbox seeds `admin@sandbox.test` with a fixed TOTP secret printed by `pnpm sandbox` (`apps/api/src/cli/sandbox-admin.ts`); `pnpm sandbox:admin-code` prints the current code. It is sandbox-only: the seed refuses when `NODE_ENV` is production or the Graph base URL is not loopback.

### Tenants (P9-03, FR-ADM-02..04 subsets)
- `GET /admin/tenants?q=&status=&cursor=`: 50 per page, newest first. Each row has:
  - name, slug, status, created, owner email
  - number of active members and of channels
  - messages in the last 7 days
  - last active (the newest message)
- `GET /admin/tenants/:id`:
  - the profile and the owner
  - members (name, email, role, status)
  - channels with health (type, name, status, reason, token expiry, quality, last webhook)
  - the internal note
  - the last 20 admin actions on the tenant
- `POST /admin/tenants/:id/suspend` and `/unsuspend` with `{ reason }`:
  - The reason is required, 3 to 500 characters.
  - Suspend sets `status = 'suspended'` and keeps the previous status in a new column `tenants.status_before_suspend`; unsuspend restores it.
  - Suspending an already suspended tenant answers 409.
  - Each writes a platform audit entry with before, after and reason.
- `PUT /admin/tenants/:id/note` with `{ note, reason }` (note up to 2000 characters) sets the new column `tenants.internal_note`.
- **Reading across tenants without bypassing RLS:**
  - Member counts and owners come from platform tables.
  - Channel and message figures are read per tenant through `db.withTenant` (one short transaction per listed tenant, at most 50 per page). The admin module never uses a BYPASSRLS connection.
  - This fits beta scale (hundreds of tenants). M3's full Super Admin can move to a rollup table.
- **Suspended means sending is blocked; sign-in and inbound continue** (plan §4.6):
  - API: sending a message or a template and retrying a send answer 403 `WORKSPACE_SUSPENDED` while the workspace is suspended. The check reads the tenant row on each send, so it applies at once (the plan allows 60 seconds).
  - Worker: the outbound processor checks the tenant before calling the channel. A send queued before the suspension fails with error `workspace_suspended`, and the message shows "Failed".
  - Inbound webhooks, the worker pipeline, notifications and channel checks are unchanged.
  - Web: `GET /v1/workspace` gains `status`. While it is `suspended`, the composer is replaced by a notice ("This workspace is suspended, so messages cannot be sent. Contact support."), like the disconnected-channel notice.

### Webhooks (P9-06, FR-ADM-10)
- `GET /admin/webhook-events?tenantId=&unrouted=&assetId=&from=&to=&cursor=`: newest first, 50 per page, without payloads. Each row has id, time, tenant, asset ids, processed at, error.
  - `unrouted=true` lists events that matched no workspace (`tenant_id` null). This is the M1-15 item "visible in Admin lite".
- `GET /admin/webhook-events/:id` adds the payload. It is shown to the admin and never logged (rule 7).
- `POST /admin/webhook-events/replay` with `{ ids: [...] (1..100) }` or `{ from, to, tenantId? }`, plus a `reason`:
  - A range takes at most 500 events, or answers 422 with the count.
  - Each event is queued again as `meta.event` with `replay: true` and a fresh job id (`replay-<eventId>-<time>`; BullMQ refuses `:` in job ids).
  - It writes one audit entry with the ids and the reason.
- Worker:
  - With `replay: true`, the processor runs even if the event was processed before.
  - Processing stays idempotent: `message_external_ids` drops messages already stored, status updates only move forward, and contacts and conversations are found or created.
  - An event that was unrouted is routed again, so replaying it after its channel is connected delivers it.
  - `processed_at` and `error` are updated on every run.

### Channel health (FR-ADM-09 subset)
`GET /admin/channels/health` returns, across tenants:
- channels whose status is `needs_attention` or `disconnected`
- channels whose token expires within 7 days
- WhatsApp numbers with YELLOW or RED quality

Each row has the tenant and the reason. The tenants are read from `channel_routes` (platform), then each tenant's channels through `withTenant`.

### Audit (FR-ADM-18 subset)
- `GET /admin/audit-logs?tenantId=&action=&cursor=`, newest first.
- Every admin write records a platform audit entry with admin, tenant, action, before and after, reason and IP: suspend, unsuspend, note, replay, login.
- Action names live in `packages/shared/src/audit.ts`.

### Admin web (`apps/admin`)
- React Router routes:
  - `/login` (email, password, 6-digit code)
  - `/tenants`, `/tenants/:id`
  - `/webhooks`, `/webhooks/:id`
  - `/channels`
  - `/audit`
- The shell has a side nav and the colour mode toggle, like the tenant app, with Astryx components and Paper & Pastel rules.
- Every action that changes something opens a dialog that needs a reason.
- States:
  - every list has loading, empty and error with retry
  - a failed write shows the API's message
- The Vite dev server proxies `/admin` to the API (same-site cookie). `pnpm dev` and the sandbox serve the admin app on its own port.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Admin token is rejected by the tenant API and vice versa (plan M1-30) | API int: an admin access token on `/v1/workspace` → 401; a tenant access token on `/admin/tenants` → 401; a token signed with the other key or audience → 401; no token → 401. Route-access test: every `/admin` route declares an admin permission. |
| Sign-in always needs TOTP (P9-01) | API int: right password without code → 422; wrong code → 401 `ADMIN_LOGIN_FAILED`; a code is not accepted twice; lockout after repeated failures; refresh rotates and the old token is refused; logout revokes; the session ends after 12 hours. Script unit: `admin:create` refuses a duplicate and a breached password. |
| Suspending a tenant blocks sending within 60 seconds; inbound keeps storing (plan M1-30) | API int: after suspend, send and template send answer 403 `WORKSPACE_SUSPENDED` at once and sign-in still works; unsuspend restores the previous status and sending. Worker int: a send queued before the suspension fails with `workspace_suspended` without calling the channel; an inbound webhook for the suspended workspace is still stored as a message. Browser: the composer shows the suspended notice. |
| Replaying an event processes idempotently (plan M1-30) | Worker int: replaying a processed message event twice leaves one message; replaying an unrouted event after its route exists delivers it once. API int: replay by ids and by range queues jobs with `replay: true`; a range over 500 → 422; a support admin cannot replay (403). |
| Every action writes a platform audit entry with reason (P9-03) | API int: suspend, unsuspend, note and replay each write one entry with before, after, reason and admin id; a missing reason → 422. |
| Tenants, webhooks, channel health and audit screens (plan §4.6) | API int: list with counts per tenant (two tenants with different data), search, detail, unrouted filter, payload view, channel health across two tenants. Browser (admin app): login, tenants list and suspend dialog, webhook payload and replay, channel health, audit; empty and error states. e2e: axe on each admin screen in both modes. |

## Decisions made while building
- The admin app's copy is English only, without the i18n catalogue: it is an internal tool for the founders (plan §4.6), and the tenant app's catalogue stays tenant-facing.
- Replay by date range is API only (`POST /admin/webhook-events/replay` with `from`/`to`). The Webhooks screen replays one event, or the events on screen (at most 100), so an admin always sees what they replay.
- Admin validation errors answer 422 `VALIDATION_FAILED`, like the tenant API. Failed admin sign-ins are logged (no secrets), not written to the audit log; successful ones write `admin.login`.

## Evidence
- API int: `admin-auth.int.test.ts` (realm, TOTP, lockout, sessions, `admin:create`) and `admin-data.int.test.ts` (14 tests: lists, detail, suspend and unsuspend, note, audit, roles, webhooks, replay, the real BullMQ queue, channel health).
- Worker int: `inbound-pipeline.int.test.ts` (suspended sends fail as `workspace_suspended`, inbound still stored, replay twice leaves one message, unrouted replay delivered once).
- Browser: `apps/admin/src/admin.browser.test.tsx` (12 tests); `apps/web` `thread.browser.test.tsx` (suspended notice).
- e2e: `apps/admin/e2e/admin.spec.ts`, axe on login and six screens in light and dark at 375 and 1280, no overflow.
- Sandbox: signed in at `http://localhost:5274` with the seeded admin; a reused code was refused and the next one accepted; screenshots of every screen in light, dark and phone were reviewed.

## Not verifiable here
- A real deployment at `admin.<domain>` with its own origin and cookies (staging).
- The optional IP allowlist (FR-ADM-17) is a deployment setting (reverse proxy) and is documented, not built.
