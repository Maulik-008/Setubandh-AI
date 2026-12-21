# M1-35 Help articles and private pilot

Status: articles done; the private pilot is pending (it needs real businesses and the real Meta app)

References:
- plan §4.7 (launch must-haves: the four help articles), §9 ticket M1-35, §12 launch checklist ("Help articles published; support email working"), §13 (running the beta)
- requirements P10-07 (help centre articles; the MVP 1 plan narrows it to four)
- `docs/specs/m1-22-window-and-templates/spec.md`, `m1-24-connect-facebook-instagram`, `m1-31-beta-limits-signup-mode`, `m1-32-legal-data-deletion-export` (the facts the articles describe)

## Scope

In:
- Four help articles, public in the web app, signed in or out, in the public reading layout the legal pages use:
  - `/help/connect-whatsapp`: Connect WhatsApp
  - `/help/connect-facebook-instagram`: Connect Facebook and Instagram
  - `/help/invite-your-team`: Invite your team
  - `/help/24-hour-window`: Why can't I reply after 24 hours?
- `/help`: the list of articles.
- Each article ends with a contact line using the support email the server already publishes (`GET /v1/legal`, `LEGAL_EMAIL`).
- Links to the right article from the screens where people get stuck:
  - Settings › Channels ("Before you connect" box and the Facebook card).
  - Settings › Members (the page lead).
  - The thread's closed-window notice.
  - The public link row under the sign-in card and on the reading pages gets "Help".
- A pilot runbook `docs/runbooks/private-pilot.md`: onboarding 3 to 5 businesses as Meta testers, the daily check-in, what to record, and how issues become tickets.

Out:
- Running the pilot itself (real businesses, real Meta app in development mode, a week of check-ins). It cannot happen in this environment; the acceptance box stays open.
- A searchable help centre, Hindi translations, articles for MVP 2 features (requirements P10-07 lists import products, AI setup, follow-ups: MVP 2).

## Design

- Content lives in `apps/web/src/pages/help/articles.ts` as typed data (title, summary, sections of paragraphs, numbered steps and bullet lists), English only like the legal text. An on-screen label is written as its `en.json` key in double square brackets and rendered in bold from the app's own strings, so the articles cannot drift from the product's wording. Beta limits are the `beta` plan's (migration 0028: 5 members, 1 WhatsApp number, 2 Pages, 2 Instagram accounts); the articles point to Settings for a workspace's own.
- Slugs and `helpPath` live in `slugs.ts`, so the router and the linking screens do not load the article text.
- `HelpArticlePage` renders one article; `HelpIndexPage` lists all four with their summaries. Each slug is its own route, so an unknown slug is the not-found page.
- `helpPath(slug)` is the only way other screens build a link, so a renamed slug fails the type check.
- The routes join the existing public reading layout (`LegalLayout`), which already has the brand link, theme toggle and the link row.
- No API, migration or new permission.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| The four articles are published, public, signed in or out | Browser test: each path renders its title and a section heading signed out; one signed in; document title set. |
| The help list links every article | Browser test: `/help` lists four links and opening one shows the article. |
| Articles reach the support email | Browser test: the contact line shows the email from `/v1/legal`; when that fails, the article still renders without it. |
| Screens link to the right article | Browser tests: Channels, Members and the closed-window notice link to their article's path. |
| Unknown article | Browser test: `/help/nope` shows the not-found page. |
| Copy matches the product | Unit test `articles.test.ts`: every quoted label key exists in `en.json` as a plain string; no em dashes or stray brackets (a misspelt key was tried and fails). |
| Accessible in both modes | e2e `auth.spec.ts`: axe on the list and all four articles at 375 and 1280, light and dark, with no sideways scroll. |
| Each pilot replied to real customers on 5 days | Not testable here; open until the pilot runs (runbook written). |

## Not verifiable here

- The private pilot and its outcome.
- A real support mailbox receiving mail at `LEGAL_EMAIL`.

## Evidence

- Web unit 45/45 and browser 181/181 pass (help: 10 browser, 9 unit); typecheck and lint clean.
- e2e (chromium-desktop): the help sweep is axe clean in both modes at both widths. The Members screen
  baseline changes (new link); its baselines are removed for CI to regenerate them, as in M1-31.
- `pnpm ui:audit`: no new findings (the 22 warnings in `apps/web/src` are the emoji picker's, as before).
- Screenshots looked at: an article at 1280 in light and dark, the list at 375.

## Open items

- The support email is `LEGAL_EMAIL`, the address the legal pages publish. If support should use a
  different mailbox, add a setting then.
- The pilot: follow `docs/runbooks/private-pilot.md`; the plan box stays open until it is done.
