# Production readiness review

Status: done (December 2026). Asked for by the owner after redesign phase 7: a complete review, end-to-end testing of every feature, and an app that is ready for production.

## How it was reviewed

- Every feature was used in a real browser against the sandbox (whole app, fake Meta), as four journeys of 49 steps: start (sign up to connected channels), inbox, health and account, admin.
- The code and the production setup were read for one question: what happens when something fails? Database, Valkey, Meta, a deploy, a full disk, a lost job.
- An outage drill on the running sandbox: Postgres restarted under the app, and Valkey stopped while a customer wrote and an agent replied.

## What was found and fixed

| Area | Before | Now | Test |
|---|---|---|---|
| Staying signed in | Any failed session refresh signed the person out, also a deploy or a rate limit | Only a refused session signs out; everything else is tried again, with a line that says so | `src/api`, `src/pages/auth`, `auth-reset.int` |
| Screens | A failed background refresh replaced a loaded screen with an error; a rate limit was shown as a connection problem | Loaded data stays; a rate limit is waited out | `shell.browser`, `src/api/retry` |
| Sending | A crash after Meta accepted a message sent it again; a failed caption sent the file again | Once accepted, a message is only recorded; the caption is its own step | `messaging-pipeline.int` |
| Slow Meta answers | One job at a time: one slow answer (up to 10 s) held up every workspace's replies, files and incoming messages | Sends, files, emails and deliveries run side by side; replies in one conversation keep their order, and a reply sent from Meta's inbox waits for the message it answers (it used to be lost when that message was retried) | `messaging-pipeline.int` |
| Waiting replies | A reply whose job was lost waited forever | It fails with Retry; a sweep every 5 minutes finds lost ones | `messages.int`, `recovery.int` |
| Incoming messages | A delivery for two workspaces reached neither; a lost job meant a lost message; a delivery over 1 MiB was refused | Each workspace gets its part; a sweep queues unprocessed deliveries again; Meta's route takes 4 MiB | `recovery.int`, `webhooks.int` |
| Valkey away | Every request failed, and the first use of a queue hung until Valkey was back | The inbox stays readable, replies fail with Retry in seconds | `job-producer.int`, `api-rate-limit.int` |
| Postgres restart | A broken idle connection ended the process | It is logged and replaced | `webhook-events.int` (packages/db) |
| Deploys | The API waited for open browsers until it was killed; `deploy.sh` said "Deployed" without checking | Realtime connections close first; the script waits for healthy containers and prints the way back | `realtime.int` |
| Backups | The restore drill could not start with the server's own settings, and the restore could not read the bucket | Both run in the harness with the production settings | `infra/prod/backup/test/drill.sh` |
| Privacy | Raw Meta deliveries, which hold messages, were kept for good | Deleted after 30 days | `recovery.int`, `webhook-events.int` |
| Alerts | Nothing fired when Meta's deliveries were refused, jobs failed, or Postgres or Valkey went down | Four alerts, each with first steps in the runbook | `alerts.test.yml` |

New runbooks: `deploy-and-rollback.md`, `meta-token-expiry.md`. Corrected: `restore.md`, `incident-response.md`, `meta-webhooks.md`.

## Decisions

- **A lost send is never sent again by the system.** The customer may have it already, and a reply hours late can be worse than none. The agent decides, with Retry.
- **The request limit lets people through without Valkey; the sign-in limits do not.** The first protects against overuse, the others against guessing passwords.
- **Meta timeouts are still retried** (requirements §10.5). If Meta accepted a message and its answer was lost, the customer can get it twice. Meta offers no key to prevent that.

## Left open on purpose

- One worker process. Everything is ready for a second one (locks and order checks are in Postgres); add it when the queue age alert says so.
- Every service gets the whole environment file. Splitting it per service is worth doing before other people get access to the server.
- `caddy:2-alpine` and `uptime-kuma:2` follow their major version. Pin them at the first production deploy.

## Needs access outside this repository

- Meta: business verification, App Review, and the checks against real WhatsApp, Messenger and Instagram.
- Servers: staging and production, DNS, R2, Sentry, SMTP and the alert address, an outside uptime check. Then the restore drill and the load test on that server.
- People: legal review, penetration test, private pilot, launch (M1-36).
