# Setubandh AI — rules for Claude Code

> Product working name in the docs is **Orbit**. The repo and product are **Setubandh AI**. Treat "Orbit" in `docs/` as the same product; do not rename inside docs or code unless asked (requirements Q-01).

## Project status

**Week 1 foundations done (M1-01 to M1-07).** The pnpm + Turborepo monorepo, strict TypeScript, ESLint module boundaries and the full test harness exist. Also in place: the local Docker stack and typed config (`packages/env`); the API/worker skeletons (errors, logging, health, OpenAPI, BullMQ); the database foundation (`packages/db`: Drizzle, `withTenant`, RLS; read `packages/db/README.md` before adding a tenant table); the design system (Astryx + Paper & Pastel in `packages/ui`; `apps/web` shows its specimen page); CI (`.github/workflows/ci.yml`) and Docker images (`infra/docker/`). **Week 2 done (M1-09 to M1-13):** auth with optional 2FA, workspaces/members/roles (`apps/api/src/modules/{auth,tenancy}`; access decorators in `apps/api/src/core/access.ts`), append-only audit log and the tenant isolation suite (`modules/audit`, read `packages/db/README.md`), and the web app (React Router routes in `apps/web/src/app/router.tsx`, API client `src/api/client.ts`, shell in `src/shell`, settings in `src/pages/settings`). **M1-14 done:** email templates (`apps/api/src/modules/email`, sent by the worker from the `email` queue) and files with signed URLs (`apps/api/src/modules/files`, keys under `tenants/{id}/`). **Week 3 built (M1-15 to M1-17; real-Meta checks pending, see `docs/guides/meta-dev-setup.md` §6a):** webhook ingress (`apps/api/src/modules/webhooks`, worker `modules/webhooks`, tables `webhook_events` + `channel_routes`, runbook `docs/runbooks/meta-webhooks.md`), Connect WhatsApp (`apps/api/src/modules/channels`, Settings › Channels, tables `channels` + `wa_templates`), and the WhatsApp adapter (`packages/channels`: Graph client, `parseWhatsAppWebhook`, `WhatsAppSender`, error table; fixtures in `packages/testing/fixtures/meta`, fake Graph API `startFakeGraph`). **M1-18 done:** inbound pipeline (worker `modules/{webhooks,inbox,media}`: `meta.event` → contacts, conversations, partitioned `messages`, `message_external_ids` dedup, `attachments`; `media.download` copies media to S3; `message.received` on the Valkey channel `app-events`) and `GET /v1/attachments/:id` (API `modules/inbox`). **M1-19 done:** realtime gateway (API `modules/realtime`: Socket.IO `/rt`, Redis Streams adapter, rooms in `rooms.ts`, relays `app-events`; web `src/realtime`: one socket per tab, events invalidate `[workspaceId, 'conversations']`; spec `docs/specs/m1-19-realtime/spec.md`). **M1-20 done:** inbox list (API `modules/inbox`: `GET /v1/conversations` with views, channel filter, search and keyset cursor, `/counts`, `POST /:id/read`; migration 0018 search indexes; web `src/pages/app/inbox` with URL filters and TanStack Virtual rows; spec `docs/specs/m1-20-inbox-list/spec.md`). **M1-21 done:** thread and composer (API `modules/inbox`: thread, `POST …/messages` with `Idempotency-Key` and retry, notes with @mentions writing `notifications`; `modules/saved-replies` for `/v1/canned-responses`; worker `modules/outbound` sends through `WhatsAppSender`; tables `message_idempotency_keys`, `notes`, `notifications`, `canned_responses`; web `src/pages/app/inbox/thread`, Settings › Saved replies; spec `docs/specs/m1-21-thread-composer/spec.md`). **M1-22 done:** 24-hour window and templates (`packages/shared` `window.ts`/`templates.ts`; API refuses free text outside the window with `CONVERSATION_WINDOW_CLOSED`, `GET /v1/conversations/:id/templates`, template sends; worker `modules/channels` `templates.sync` on the `channels` queue and `template_status` webhooks; web countdown chip and closed-window template composer; spec `docs/specs/m1-22-window-and-templates/spec.md`). **M1-23 done:** assignment, status and presence (API `modules/inbox` `ownership.{service,repository}.ts`: `POST /v1/conversations/:id/assign`, `PATCH /v1/conversations/:id`, system events, `assigned` notifications, workspace `assignOnReply`; migration 0022; worker reopens a resolved conversation on a new message; realtime `presence.viewers`/`presence.typing` and room eviction on reassignment; web `thread/OwnershipBar.tsx`, `PresenceLine.tsx`, `src/realtime/presence.ts`; spec `docs/specs/m1-23-assignment-status-presence/spec.md`). **M1-24 built (real-Meta staging check pending):** connect Facebook Pages and Instagram (API `modules/channels` `facebook-connect.service.ts`: `GET /v1/channels/facebook/config`, `POST …/facebook/pages` (sealed 15-minute Valkey session) and `…/facebook/connect`; channels `messenger` (route `fb_page`) and `instagram` (route `ig_account`); `packages/channels` `meta/pages.ts`; env `META_FBL_CONFIG_ID`; web `pages/settings/{ConnectFacebook,FacebookPagesDialog}.tsx`; fake Meta Facebook Login in `packages/meta-sandbox`; spec `docs/specs/m1-24-connect-facebook-instagram/spec.md`). **M1-25 built (real-Meta check pending):** Messenger and Instagram adapters (`packages/channels` `meta/messaging-{parse,sender,errors}.ts`, `downloadMetaCdnMedia`; `packages/shared` `messaging.ts`, content types `story_reply`/`story_mention`/`shared_post`; migration 0023 sender `outside` for echoes from Meta's inbox; worker `processMessaging` with profile lookups, echoes, deliveries and read watermarks, media and outbound branching on channel type; web shows the new types and "Sent outside"; fake Meta customer simulator covers both channels; spec `docs/specs/m1-25-messenger-instagram-adapters/spec.md`). **M1-26 built (real-Meta check pending):** channel health (migration 0024 `status_reason`, `token_expires_at`; `packages/channels` `meta/health.ts` with `debugToken` and `sendFailureReason`; worker `modules/platform` `channel-health.service.ts`: daily `platform.channels-health` fan-out, `platform.channel-check`, `flag` on a failed send with notifications, email and audit; API `GET /v1/channels/:id/health`, `DELETE /v1/channels/:id`, reconnect in place in both connect flows; web card health rows, Reconnect and Disconnect, thread notice when disconnected; realtime `channel.health`; spec `docs/specs/m1-26-channel-health/spec.md`). **M1-27 done:** contact panel (API `modules/contacts`: `GET`/`PATCH /v1/contacts/:id`, visible only through a visible conversation, publishes `conversation.changed`; `packages/shared` `contacts.ts`; web `src/pages/app/inbox/contact/ContactPanel.tsx`, 300 px rail at 2xl and a Drawer below; spec `docs/specs/m1-27-contact-panel/spec.md`). **M1-28 done:** Home (migration 0025 `home_metrics`, RLS; worker `modules/metrics` `HomeMetricsService` run by the platform queue's `platform.home-metrics` fan-out every 5 minutes as `metrics.home`; API `modules/home` `GET /v1/home/summary` with the waiting list from `InboxAccessService.waiting` and the setup checklist; web `src/pages/app/HomePage.tsx` and `pages/app/home/`; spec `docs/specs/m1-28-home/spec.md`). **M1-29 done (real browser push checked in staging):** notifications (migration 0026: `memberships.notification_preferences`, platform table `push_subscriptions`; `packages/shared` `notifications.ts` with the event/channel matrix and push payloads; API `modules/notifications`: `GET /v1/notifications`, `POST …/read`, `GET`/`PUT /v1/me/notification-preferences`, users module `POST`/`DELETE /v1/me/push-subscriptions`; worker `modules/platform` `push.service.ts` (`web-push`, MPL-2.0) and `notifications.service.ts` on the `notifications` queue (`notifications.inbound`, `notifications.push`); web `shell/NotificationsButton.tsx`, `pages/settings/NotificationsSection.tsx`, `src/notifications/{push,sound}.ts`, `public/sw.js`; spec `docs/specs/m1-29-notifications/spec.md`). **M1-30 done (deployment pending):** Admin lite (API `modules/platform-admin`: admin realm with mandatory TOTP and its own token audience, `@AdminRealm`/`@AdminPermission`, `/admin/tenants` list, detail, suspend/unsuspend and note, `/admin/webhook-events` list, payload and replay (worker `replay` flag, idempotent), `/admin/channels/health`, `/admin/audit-logs`, every write in `platform_audit_logs` with a reason; suspended workspaces get 403 `WORKSPACE_SUSPENDED` on send and the worker fails queued sends; `pnpm admin:create`; app `apps/admin` (English only) on port 5274 in the sandbox with `admin@sandbox.test`, code from `pnpm sandbox:admin-code`; spec `docs/specs/m1-30-admin-lite/spec.md`). **M1-31 done:** beta limits and signup mode (migration 0028: platform tables `plans` (row `beta`), `entitlement_overrides`, `system_settings` (`signup_mode`), `invite_codes` (hash only); `packages/shared` `limits.ts`; API `modules/billing` `EntitlementsService` (Valkey `entitlements:{id}`, 60 s, invalidated on admin change) used for channel and seat limits, `GET /v1/workspace/limits`, `GET /v1/auth/signup-config`, signup refuses without a valid code in `invite_code` mode (`INVITE_CODE_REQUIRED`); admin `POST /admin/tenants/:id/limits`, `GET`/`PUT /admin/signup`, `/admin/invite-codes`; web seats on Members and the invite code field; admin Limits section and Signup screen; spec `docs/specs/m1-31-beta-limits-signup-mode/spec.md`). **M1-32 done (legal review and real-Meta callback pending):** legal pages and data (migrations 0029 consent on `users`/`tenants`, 0030 platform table `data_deletion_requests`; `packages/shared` `legal.ts` with `LEGAL_VERSION`; API `modules/legal` `GET /v1/legal` from env `LEGAL_ENTITY`/`LEGAL_EMAIL`/`LEGAL_GRIEVANCE_OFFICER`, signup requires `acceptedTerms`; webhooks module `POST /webhooks/meta/data-deletion` (`parseSignedRequest` in `packages/channels`) and `GET /v1/data-deletion/:code`; worker `modules/platform` `data-deletion.service.ts` (`platform.data-deletion`) and `retention.service.ts` (daily `platform.retention` → `retention.tenant`); `pnpm admin:export-workspace` and `pnpm admin:delete-workspace` (`modules/platform-admin/workspace-{export,delete}.ts`, fflate); web `src/pages/legal` (`/legal/*`, `/data-deletion`); spec `docs/specs/m1-32-legal-data-deletion-export/spec.md`). **M1-33 done (pen test and real-Meta CSP check pending):** security pass (CSP per app in `infra/docker/csp/{web,admin}.caddy` with `MEDIA_ORIGIN`, read by the e2e preview through `read.mjs`; e2e fails on any CSP violation; a new inline style needs its hash in both snippets; Zod runs jitless in the browser; API headers and `no-store` in `app.setup.ts`; per-user and per-workspace limits `modules/tenancy/api-rate-limit.guard.ts` with env `API_USER_REQUESTS_PER_MINUTE`/`API_TENANT_REQUESTS_PER_MINUTE`; CI `security` job (`pnpm audit`, Semgrep `.semgrep/rules.yml`) and Trivy in `images` with `.trivyignore.yaml`; review `docs/security/asvs-l2-review.md`; spec `docs/specs/m1-33-security-pass/spec.md`). **M1-34 done (production server, R2, Sentry project and alert email pending):** backups, monitoring, load (production compose `infra/prod/` with `deploy.sh`; `pg_basebackup` and WAL archiving to R2 with rclone, `restore-drill.sh`, ADR 0013, runbook `docs/runbooks/restore.md`; Prometheus metrics on `METRICS_PORT` (empty = off) in API `core/metrics.ts` and worker `core/metrics.ts`; alert rules, Alertmanager (`start.sh` renders env) and Grafana in `infra/prod/monitoring`, CI `ops-config` job; Sentry in API, worker, web and admin with shared scrubbing `packages/shared` `sentry-scrub.ts`, browser DSN filled by Caddy templates; runbook `docs/runbooks/incident-response.md`; k6 in `load/` with `seed-agents.mjs` and `local-target.mjs`, README `load/README.md`; spec `docs/specs/m1-34-backups-monitoring-load/spec.md`). **M1-35 articles done (private pilot pending):** help articles (web `src/pages/help`: public `/help` and four articles in the reading layout, content in `articles.ts` with on-screen labels as `[[en.json key]]`, links via `helpPath` from `slugs.ts`; linked from Channels, Members, the closed-window composer and the public link row; pilot runbook `docs/runbooks/private-pilot.md`; spec `docs/specs/m1-35-help-articles-pilot/spec.md`). **UI redesign done** (phases 0 to 7, `docs/specs/ui-redesign/spec.md`; ADR 0014: blue for the team, teal for automation; kit `StatusPill`, `PageHeader`, `CountUp`, `CopyButton`, `PasswordReveal`). **Production readiness review done** (`docs/specs/production-readiness/spec.md`): the API adds jobs only through `JobProducer` (`apps/api/src/core/job-producer.ts`, gives up after 3 s); worker `modules/platform` `recovery.service.ts` sweeps lost webhook jobs and sends every 5 minutes and deletes raw webhook events after 30 days (migration 0031); a send Meta accepted is never repeated. Do not assume a script or folder exists until its ticket is done.

## Read first

- `docs/requirements.md` — single source of truth (PRD + TRD). Read only the sections the ticket references.
- `docs/plan/01-mvp-1-unified-inbox.md` — **MVP 1 scope only.** Anything not listed there is out of scope for MVP 1, even if `requirements.md` mentions it. If it is needed, add it to the plan file first.
- `docs/plan/02-mvp-2-ai-answers.md`, `docs/plan/03-later-milestones-m3-m6.md` — later work; do not build ahead.
- `docs/prototype/setubandh_prototype.html` — interactive UI reference (layout and behaviour, not production code).
- For any UI work: `.claude/skills/paper-pastel-studio/SKILL.md` then the "Design system (Astryx)" section below and ADR 0012.

## Stack (target, per requirements §4.3 and ADR 0011)

pnpm + Turborepo monorepo. Backend: Node 26 LTS, NestJS 12 (Fastify 5), Drizzle ORM 0.45 (pinned), PostgreSQL 18 + pgvector, BullMQ v6 OSS + Valkey 8.1, Socket.IO, Cloudflare R2 via the S3 API (ADR 0011).
Frontend: React 19, Vite 8, Astryx (`@astryxdesign/core`) themed with Paper & Pastel, Tailwind v4 via the Astryx bridge, TanStack Query, React Router v7, Zod.
AI (MVP 2): Claude API via `@anthropic-ai/sdk`; model IDs come from config, never hard-coded.

## Commands

Available now: `pnpm env:init` | `pnpm env:check` | `pnpm dev` | `pnpm admin:create` / `admin:export-workspace` / `admin:delete-workspace` | `pnpm sandbox` / `:down` / `:reset` (whole app + fake Meta, no credentials: `docs/guides/sandbox.md`) | `pnpm dev:services` / `:down` / `:reset` | `pnpm db:migrate` | `pnpm db:seed` | `pnpm build` | `pnpm lint` | `pnpm typecheck` | `pnpm test` | `pnpm test:integration` (Docker) | `pnpm test:browser` | `pnpm test:e2e` | `pnpm ui:audit` (contrast.py + audit.py, Python 3) | `pnpm format` | `pnpm format:check`. How to write each kind of test: `docs/testing.md`.
Later tickets add: `pnpm ai:evals` (MVP 2).

## Non-negotiable rules

1. **Tenant isolation:** every tenant query goes through `db.withTenant()`. Never use the raw pool outside `packages/db`. Every new tenant table needs `tenant_id`, an RLS policy (USING + WITH CHECK), FORCE RLS, and a test in the isolation suite.
2. Validate every input with a Zod schema from `packages/shared`. Share schemas between API and UI.
3. **Permissions:** every endpoint declares `@RequirePermission(...)`. UI uses `<Can>`. The server is the authority.
4. Money is integer minor units + currency. Never floats.
5. The AI never states prices from memory; prices come from tools. New AI behaviour needs an eval case.
6. Webhook handlers only verify, store and enqueue. Processing happens in the worker and must be idempotent.
7. No secrets, tokens or message bodies in logs.
8. UI: Astryx components first; Paper & Pastel rules (one ink CTA per view, six category hues, tokens only, Lucide icons stroke 1.75, Geist fonts, every state designed, WCAG 2.2 AA). No raw hex, no Tailwind palette classes, no class names built by concatenation.
9. Every acceptance criterion in the ticket has a test.
10. Do not add features that are not in the ticket. Ask when the document is unclear.

## Working agreement

- **One ticket = one branch = one session.** Branch name: `m1-09-auth-core` (milestone ticket ID + slug).
- **Plan first.** Read the ticket and its referenced sections, propose a plan (files, migrations, API, UI, tests), and wait for approval before writing code.
- Tests ship with the code. Keep diffs small; split a ticket past ~600 changed lines.
- **Never** push to `main`, force-push, or commit/edit real secrets or `.env` files. Only `.env.example` (names, no values) is tracked.
- If a decision changes, update the docs first (new ADR in `docs/adr/`), then code. ADR-01 to ADR-10 are settled (requirements §4.4); do not reopen them inside a ticket.
- Definition of Done: `docs/plan/01-mvp-1-unified-inbox.md` §11 (and requirements §17.5).

## Conventions

- Modules: `apps/api/src/modules/<module>/{controller,service,repository,dto}.ts`; import other modules only via their service (eslint-plugin-boundaries).
- Errors: throw `AppError(code)` from `packages/shared/errors.ts`.
- Commits: Conventional Commits with the ticket ID, e.g. `feat(inbox): take over conversation [M1-23]`.

## Slash commands (`.claude/commands/`)

`/ticket <ID>` load a ticket and propose a plan · `/rls-check` scan the diff for tenant-isolation gaps · `/ui-review` Paper & Pastel review of changed screens · `/evals` run AI evals (MVP 2+)

## Agent skills

### Issue tracker

Specs and issues are local Markdown in `docs/specs/<ticket-id>-<slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.

### Installed skills

Third-party skills and their licences are listed in `.claude/skills/THIRD_PARTY_SKILLS.md`. Stack skills: `nestjs-best-practices`, `postgres-best-practices`, `playwright-cli`, `react-composition-patterns`, `tdd`, `property-based-testing`, `differential-review`, `supply-chain-risk-auditor`. Their "Setubandh AI overrides" notes and this file win over their examples.

## Design system (Astryx) — repo rules

The block after this section is written by `astryx init` (refresh it with `astryx init --agent claude` after an upgrade; do not hand-edit it). Where it disagrees with this repo, these rules win:

- Run the CLI as `pnpm --filter @setubandh/ui exec astryx <cmd>` (it is pinned with Core at 0.7.17; all `@astryxdesign/*` versions stay exact and equal).
- **Tailwind v4 is set up** (Astryx bridge + cascade layers in `packages/ui/styles/globals.css`): use utilities for layout. Colours, radius and shadows come from the theme, never page styles. Extra identity utilities: `bg-cta`, `bg-surface-1..5`, `bg-tint-{hue}`, `bg-chip-{hue}/15`, `text-chip-{hue}-ink`, `bg-on-tint`; take hue classes from `CATEGORY_CLASSES` (never concatenate). `text-primary` = primary text, `text-accent` = cobalt.
- Theme: edit values in `packages/ui/src/theme/tokens.ts` and mappings in `paperPastelTheme.ts`, then `pnpm --filter @setubandh/ui theme:build`. Do not use the experimental theme editor or `theme add`; ADR 0012 has the token and button-variant mapping.
- Apps import `@setubandh/ui/globals.css` first in `main.tsx` and wrap in `<AppTheme>` (Astryx `<Theme>`); the mode switch is `<ColorModeToggle>`.
- Button: `variant="primary"` is the ink pill, one per view; default (secondary) is the outline pill; `destructive` is an outline too. Icons: `<LineIcon icon={...} />` (Lucide, stroke 1.75).
- Before finishing UI work: `pnpm ui:audit`, axe via `expectAccessible` in both modes, and look at the screenshots.

<!-- ASTRYX:START -->
Astryx v0.7.17 · 174 components
CLI: run every command as `pnpm dlx @astryxdesign/cli@0.7.17 <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then tokens (var(--color-*|--spacing-*|--radius-*)). No raw hex/px. No StyleX/Tailwind compiler here — don't use xstyle/utility classes directly. Some templates use StyleX and need a compiler plugin; see `astryx docs styling-overview`.
- THEMES: palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app (`editor set <name> spacing tight`), never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page: `editor how "<ask>"` names the `set … --on <part>` line. No app yet: `astryx experimental theme preview app <dir>` makes a starter app that shows the theme. To make or change a theme (colors, fonts, corners, spacing, a look from a picture), prefer the experimental theme editor over hand-written theme files: `astryx experimental theme editor new <name> --like neutral`, then `editor set <name> <thing> <value>` or `editor how "<what you want>"`; wire it with `astryx theme add <name>`; after each change look at it with `astryx experimental theme editor show <name> --png` (takes pictures of real components) and open the PNGs it writes; a theme change is not done until you have looked at the pictures. In code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any raw <div>/<span>, imported .css/@apply, or hardcoded #hex/px with the component or a token.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->
