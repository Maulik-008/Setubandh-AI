# Private pilot (M1-35)

How to run the one-week private pilot with 3 to 5 businesses before the public beta (plan §9 M1-35, §13). The pilot happens while Meta reviews the app, so pilot businesses join as app **Testers** (plan §5, `docs/guides/meta-dev-setup.md` §App Review).

**Done when** each pilot business has replied to real customers from Setubandh AI on at least 5 days. Record that in the table at the end and tick the M1-35 box in the plan.

## Before the first business

- [ ] Production is up and the launch checklist items that do not need Meta approval are done: backups running, a restore drill this month (`docs/runbooks/restore.md`), alerts reaching your phone, status page live (`docs/runbooks/incident-response.md`).
- [ ] Legal pages carry the real operator details (`LEGAL_ENTITY`, `LEGAL_EMAIL`, `LEGAL_GRIEVANCE_OFFICER`) and the legal review is done (M1-32).
- [ ] The support mailbox at `LEGAL_EMAIL` receives mail. The help articles end with that address.
- [ ] Signup mode is `invite_code` (Admin › Signup). Make one invite code per business on the same screen, so you can tell who signed up.
- [ ] Your own workspace answers support on your own WhatsApp number (plan §13, dogfooding).
- [ ] Check Meta's current development-mode rules for WhatsApp Embedded Signup with Testers. They change; note what you find in this file.

## Onboarding one business (about 30 minutes, on a call)

1. **Meta access.** In the Meta app dashboard, open App roles › Roles › Add people and add the owner's Facebook account as a **Tester**. They accept at developers.facebook.com › My Apps › requests. For Instagram, add the account under App roles › Instagram testers; they accept in Instagram (Settings › Apps and websites › Tester invites).
2. **Account.** Send the invite code. They sign up at the app's address, accept the terms and confirm their email.
3. **Channels.** With them sharing their screen, follow `/help/connect-whatsapp`, then `/help/connect-facebook-instagram`. Note every step where they hesitate.
4. **Team.** They invite one or two teammates (`/help/invite-your-team`). Beta limit: 5 members.
5. **First reply.** Ask them to message their own number from a personal phone and answer it from the inbox. Show the 24-hour chip and the template composer (`/help/24-hour-window`).
6. **Agree the week.** A short daily check-in at a fixed time, and how to reach you (support email and your WhatsApp number).

## Daily check-in (10 minutes each)

Ask, and write the answers in the business's row of the daily log:

- Did you reply to customers from Setubandh AI today? Roughly how many conversations?
- Anything that did not arrive, arrived twice, or arrived late?
- Anything you had to do in the WhatsApp app or Meta Business Suite instead? Why?
- What was confusing or slow?

Then look for yourself:

- Admin › Tenants › the workspace: channel status, last message received.
- Admin › Channel health: anything that needs attention.
- Grafana: webhook errors, queue age, the workspace's messages per day. Sentry: new errors.
- The channel's quality rating and messaging limit on its Settings › Channels card.

## Turning findings into fixes

- A bug: write it in `docs/specs/<ticket>/` as an issue with the `needs-triage` label (`docs/agents/issue-tracker.md`), with the workspace id and time, never message text or customer phone numbers.
- Something blocking a business (no messages arriving, cannot send): treat it as an incident (`docs/runbooks/incident-response.md`), SEV2 at least.
- Fix the top issues during the week. Copy problems in a help article: fix the article the same day.
- A wish for a feature outside the MVP 1 plan: note it for the week-1 call; do not build it in the pilot.

## After the week

- A 20-minute call with each business (plan §13): what they would miss, what nearly made them stop, what to fix first.
- Fill the results table and tick the M1-35 box when every business reached 5 days.

## Results

| Business (code name) | Channels | Started | Days with replies from Setubandh AI | Top issues | Done |
|---|---|---|---|---|---|
| | | | | | |

## Daily log

| Date | Business | Replied today? | Conversations | Issues |
|---|---|---|---|---|
| | | | | |
