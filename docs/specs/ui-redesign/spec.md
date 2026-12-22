# UI redesign: Paper & Pastel, closer to the prototype

Status: done (phases 0 to 7)

References: `.claude/skills/paper-pastel-studio` (identity, decisions, creative method), `docs/prototype/setubandh_prototype.html`, ADR 0012 (Astryx + Paper & Pastel), plan §4.4 (screens).

Scope rule: **visual and interaction layer only.** Routes, API calls, permissions, data, copy meaning and test ids stay. No MVP 2+ features from the prototype (AI modes, Pipeline, Orders, Knowledge, Reports, charts with no data behind them). Nothing invented: if data does not exist, the screen gets a designed empty state, not a fake number.

## What is wrong today (captured 2026-12-21, 1440 and 390, light and dark)

Global
- **No brand.** The shell shows plain mono text "Setubandh AI" floating above the sidebar. The prototype has a lockup: a mark on a pastel disc and a mono wordmark with the accent dot.
- **Every page repeats its title as a big H1** under an empty top bar, so the first useful content starts around 130 px down. The prototype puts the page title and a mono context line ("Kesari Threads · 3 channels") in the top bar and gives the space to content.
- **Channels have no colour identity.** The sidebar lists channels with the same grey glyph, and two channels both called "Sandbox Boutique" (WhatsApp and Messenger) look identical. The prototype gives each channel kind a hue chip (WhatsApp emerald, Instagram coral, Messenger blue) and a connected dot.
- **Selected and active states are grey blocks** (sidebar) or a heavy blue fill (inbox row). The system wants tint or a raised hairline card.
- **Numbers are not mono or tabular** (KPI tiles, counts, ages), which the identity asks for.

Home
- KPI tiles are four identical cards (the "wall of identical cards" reject). No greeting, no date, nothing that changes with the time of day or state.
- "Waiting for a reply" is one long list where every age is the same coral pill, so nothing stands out. Avatars build initials from "#1239" ("V1").

Inbox
- Title row, then a card with search, then tabs, then a full-width channel dropdown: four rows before the first conversation. The prototype has search, view tabs and channel pills in a compact block.
- Rows have no channel colour, no status or ownership cue beyond a tiny avatar.
- The thread header splits name and actions over two rows; the 24-hour chip is a plain green pill; the empty space under a short thread feels unfinished; outbound and inbound bubbles barely differ.

Settings
- Underline tabs instead of the system's pill tab switcher.
- Channel cards are tall definition lists with a red Disconnect pill as the loudest thing on the page. The prototype uses compact rows: chip, name, mono meta (quality, tier), status pill, one quiet action, details on demand.
- Profile: inputs stretch across the whole card; sections read as a long form.

Auth and reading pages
- Narrow centred card on blank white (the "centred logo over a centred card" template look). The signup consent checkbox breaks its layout ("· Required" floats on its own line).
- No brand lockup, no sense of the product.

Phone (390)
- The home and inbox pages put the H1 and the pill nav above content; the first conversation starts about 360 px down.

## Direction

Direction A, Editorial Calm (decisions table). White paper, hairline depth, one ink CTA per view, six hues by category only, Geist, Lucide 1.75, quiet motion.

**Category mapping (one meaning each):** WhatsApp = emerald, Instagram = coral, Messenger = blue. Status: Open/needs reply = amber, Resolved = teal, Notes = amber tint (existing), Mentions/assigned = violet. KPI tiles take the hue of what they count.

**Signature element:** the **reply-window ring**: a small circular countdown around the channel chip (full at 24 h, amber under 2 h, closed shows an empty ring and "Window closed"), used in inbox rows, the thread header and Home's waiting list. It makes Meta's 24-hour rule, the product's most specific constraint, visible at a glance. Static text always carries the same meaning (never colour or motion alone).

## Plan (one commit per phase, each under ~600 lines, each verified before the next)

| Phase | Screens | What changes |
|---|---|---|
| 0 Kit | `packages/ui` + `apps/web/src/components` | `BrandLockup`, `ChannelChip` (hue by channel kind, optional connected dot), `WindowRing`, `StatTile` (mono tabular number, hue chip, three sizes: featured/secondary/minimal), `PillTabs` (wraps Astryx tabs in the pill style), `StatusPill`, `Avatar` initials fix (letters only), `PageHeader` slot for the top bar. Storybook-style specimen on the existing `/design-system` dev page. |
| 1 Shell | AppLayout, sidebar, top bar, mobile nav | Lockup in the sidebar head; nav items with icon chips and a tinted active state; channel list with `ChannelChip`, kind label and connected dot; top bar carries page title and mono context (workspace · channels connected), the notification bell and profile; the big in-page H1 goes (kept as the top bar's h1 for accessibility). Phone: one compact header row, pill nav, content starts higher. |
| 2 Inbox | list, filters, rows, thread, composer, contact panel | One compact filter block: search, view pills with mono counts, channel pills (All, WhatsApp, Instagram, Messenger, only the kinds connected) replacing the dropdown. Rows: avatar with channel chip, name, preview, mono time, `WindowRing`, unread count, assignee avatar; selected row = raised white card with hairline, not a blue fill. Thread header on one row: identity left, window ring + assignee + Resolve right. Bubbles: inbound on surface-1 hairline, outbound on a blue tint with on-tint text, mono meta under; date dividers as mono pills; a calm "start of conversation" marker for short threads. Composer keeps behaviour; Reply/Note as pill tabs, send as the ink circle. |
| 3 Home | Home | Greeting by time of day with the date and "N waiting" in mono, ink "Open inbox" CTA. KPI row in three families: featured tile for "Waiting for a reply" (the number they came for), secondary tiles for unassigned and new today, a minimal tile for median first reply. Waiting list ranked by age with `WindowRing`, the oldest three emphasised, "Show all in the inbox" link. Setup checklist as a segmented progress strip in the six hues (existing checklist data) until complete. |
| 4 Settings | Workspace, Members, Channels, Saved replies, Profile | `PillTabs`. Channels as compact rows (chip, name, mono quality · limit · last message, status pill), health details in an expandable panel, Disconnect moved into a row menu (still confirmed). Members as a table with avatar, role pill and seat meter. Saved replies as rows with the `/shortcut` in mono. Profile and Workspace in a two-column layout (label column left, fields right, sensible input widths). |
| 5 Auth and reading | Login, Signup, Forgot, Reset, Verify, Invite, 2FA, Legal, Help, Data deletion | Per-page pastel wash background (one hue family), lockup in a white pill, a wider square-ish card; signup in two columns for field pairs (name/business, email/password), consent row fixed; a short product line beside the card on desktop ("WhatsApp, Instagram and Messenger in one inbox"), no dark panel. Reading pages get the lockup and a quieter header. |
| 6 Admin | apps/admin | The same kit: lockup with an "Admin" tag, pill tabs, compact tables, status pills. |

Each phase ships with: updated browser tests where a role/label changed, e2e axe in light and dark at 375 and 1280, `pnpm ui:audit` 0 errors, screenshot baselines refreshed by CI, and before/after screenshots in this spec's Evidence.

## Engagement moments (one to three per screen, reduced-motion safe)

- Home: KPI numbers count up once on first load; the greeting changes with the time of day.
- Inbox: a new conversation row slides in softly when it arrives in realtime; the window ring drains continuously but only re-renders once a minute.
- Thread: a just-sent bubble pops in; the delivery tick flips to read.
- Settings: "Copied" flips to a check on copy actions; a channel's connected dot breathes only while a health check runs.
- Auth: password Show/Hide text pill; the signup button gets the trailing-arrow nudge.

## Not changing

Routes, permissions, API, data shapes, analytics, test ids, copy meaning, the Astryx components (themed, not replaced), the token values in `packages/ui/src/theme/tokens.ts`.

## Decision

The owner chose all six phases in one go, reviewing each phase's screenshots as it landed. Afterwards the owner asked for everything the first pass had left out; that is phase 7.

## Evidence

Before shots of the app and the prototype were taken from the running app before phase 0. After shots were taken at 1280 and 390 wide, light and dark, after each phase. Every phase passed web unit, browser and e2e tests (chromium desktop and phone, axe in both modes, CSP), `pnpm ui:audit` with 0 errors, typecheck and lint. CI regenerated the screenshot baselines for every view that changed.

| Phase | Commit | What changed |
|---|---|---|
| 0 Kit | `feat(ui)` UI-REDESIGN-0 | `BrandLockup`, `WindowRing`, `StatTile`, `avatarName`; pill side nav, segmented control and selected item in the theme; `ChannelChip`, `ChannelWindow`, `CHANNEL_HUE`; kit section on the specimen page |
| 1 Shell | `feat(web)` UI-REDESIGN-1 | Lockup in the top bar; sidebar channel rows with chip and status dot; inbox count in mono |
| 2 Inbox | `feat(web)` UI-REDESIGN-2 | Window ring around row and thread avatars, amber "left" label under 2 h; header summary; channel filter as pills; channel chip in the thread header |
| 3 Home | `feat(web)` UI-REDESIGN-3 | Greeting by time of day with date; three tile families for the numbers; segmented setup strip; ranked waiting list |
| 4 Settings | `feat(web)` UI-REDESIGN-4 | Pill tabs in one title band; two-column sections from 2xl; seat meter on Members |
| 5 Auth and reading | `feat(web)` UI-REDESIGN-5 | Lockup header and a blue showcase aside from lg on auth; lockup on legal pages; help index as category tiles |
| 6 Admin | `feat(admin)` UI-REDESIGN-6 | Lockup with a violet Admin tag in the admin bar and on sign-in |
| 7 The rest of the plan | `feat(web)`, `feat(admin)` UI-REDESIGN-7 | `StatusPill`, `PageHeader`, `CountUp`, `CopyButton`, `PasswordReveal` in the kit. Page title and context line in the top bar on every page of both apps, one compact header row on a phone. Blue team bubbles and teal automation (ADR 0014), a conversation start marker, new rows and messages easing in. The reply-window ring on Home's waiting list (`windowExpiresAt` on `GET /v1/home/summary`). Channels as rows with health on demand and Disconnect in a menu. One soft wash per auth and reading page, sign-up fields in pairs, Show/Hide on passwords. Admin: tabs per tenant (`/tenants/:id/:tab`), status pills, compact tables |

### Phase 7 fixes to existing behaviour

- The phone pill row marked Settings as current only on its first tab; it now does so on every settings page, with `aria-current`.
- A refused copy of the recovery codes failed silently; it now says what to do instead.

### Deviations from this plan

- Phase 7 ships as several commits that together pass the ~600-line guide, because the title change touches every page.
- Moments start at a quarter of full opacity, not at zero, so a message or row that just arrived can be read from its first frame. They run only without `prefers-reduced-motion`.
- The count-up plays once per session for each number, not on every visit to Home.
