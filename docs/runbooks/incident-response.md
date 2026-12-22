# Incident response

Written in M1-34. How alerts reach you, how serious an incident is, who to tell, and the first steps for each alert. The monitoring stack is in `infra/prod/monitoring` (Prometheus rules in `prometheus/alerts.yml`).

## How you hear about it

- **Alerts:** Prometheus evaluates the rules every 15 s and Alertmanager emails `ALERT_EMAIL_TO`, grouped by alert, again every 4 hours while it lasts, and once more when it clears. To get them on your phone, use an address whose mail app notifies you (a dedicated on-call inbox with push turned on, or a forwarding rule to an email-to-push service).
- **Uptime Kuma** (`https://STATUS_DOMAIN`): checks from inside the server. Set up once in its UI:
  1. Create the admin account on first visit.
  2. HTTP monitors, every 60 s: `https://APP_DOMAIN/health/ready`, `https://APP_DOMAIN/` and `https://HOOKS_DOMAIN/webhooks/meta` (expects `403`: no verify token, so the API answered).
  3. A notification: email (same SMTP settings as Alertmanager) or a phone app it supports.
  4. A status page with the first two monitors, named "Setubandh AI", public at `STATUS_DOMAIN`.
- An outside check is still needed for "the whole server is down" (Uptime Kuma runs on the same server): add one free external HTTP monitor on `https://APP_DOMAIN/health/live`.
- **Grafana** (`https://ADMIN_DOMAIN/grafana/`, admin password `GRAFANA_ADMIN_PASSWORD`): the "Setubandh overview" dashboard.
- **Sentry**: errors from the API, the worker and both browser apps.

## Severity

| Level | Meaning | Examples | Respond |
|---|---|---|---|
| **SEV1** | Customers cannot receive or send messages, or data may have leaked | API or worker down, webhooks failing, database lost, a workspace sees another's data | Now, day or night |
| **SEV2** | Working but degraded, or one safety net is gone | Queue backlog, backups failing, disk over 80%, one channel type failing | Within 2 hours, during the day |
| **SEV3** | Small or cosmetic | One workspace's channel needs reconnecting, a slow screen | Next working day |

Every alert in `alerts.yml` is `severity: page`. Choose the level from the table once you see what is wrong.

## Who to tell

- **SEV1:** post on the status page within 15 minutes ("Investigating"), update it at least every 30 minutes, and close it with a short note. Email the pilot businesses directly while the beta is small.
- **Possible data leak between workspaces, or a breach:** SEV1 whatever the size. Stop the leak first (suspend the affected workspaces in Admin lite, or take the API down), keep the logs, then tell the grievance officer (`LEGAL_GRIEVANCE_OFFICER`). Under India's DPDP Act a personal data breach is reported to the affected people (here, through their workspaces) and to the Data Protection Board; confirm the deadlines and wording with the lawyer doing the legal review (M1-32) before launch, and record them here.
- **SEV2 and SEV3:** no status page post unless customers can see it.

## First steps by alert

Run commands on the server in `/srv/setubandh` (`docker compose ...`).

### Queue backlog

`QueueBacklog`: jobs in one queue have waited over 60 s.

1. Grafana: which queue, and is "Job failures" rising with it?
2. `docker compose ps worker` and `docker compose logs --since 15m worker`. If the worker is down or stuck, `docker compose restart worker` (it finishes running jobs first).
3. `outbound` backing up with Meta errors on the dashboard: Meta is slow or rate limiting. Jobs retry with backoff; check the Meta status page, wait, and watch the queue drain.
4. `meta` backing up: incoming messages are late. If Postgres is the cause (high connections, slow queries), see "Service down" below.

### Webhook errors

`WebhookErrors`: `/webhooks/meta` answered 5xx. Meta retries for a while, then drops deliveries. SEV1.

1. `docker compose logs --since 15m api | grep webhooks`; usually Postgres or Valkey is unreachable (the endpoint only stores and queues).
2. Fix the dependency, then check that deliveries arrive again. Anything Meta stored and resent is processed once (idempotent).
3. Deliveries Meta gave up on cannot be fetched again; tell the affected workspaces their inbox may miss messages from that window. Stored events that failed later can be replayed from Admin lite (`docs/runbooks/meta-webhooks.md`).

### Webhooks refused

`WebhooksRefused`: more than half of Meta's deliveries got a 4xx for 10 minutes. No new messages arrive in any inbox. SEV1.

1. Was `META_APP_SECRET` changed, here or in the Meta app dashboard (App settings › Basic)? The signature check answers 401 when the two differ. Correct the environment file and run `docker compose up -d api`.
2. `docker compose logs --since 15m api | grep webhooks` shows the status codes. A 413 means a delivery over the 4 MiB limit for this route (`META_BODY_LIMIT` in `apps/api/src/app.setup.ts`).
3. Meta retries refused deliveries for a while, so messages usually arrive late, not never. Watch Home and the inbox of a test workspace.

### Jobs failing

`JobsFailing`: over 20 failed attempts in one queue within 15 minutes. Each retry counts, so a few bad jobs do not fire it.

1. `docker compose logs --since 15m worker | grep '"level":50'`, and Sentry: which job, which error?
2. `meta`: messages are stored but do not reach the inbox. Once fixed, replay the events from Admin › Webhooks. Events that were never processed are queued again by themselves every 5 minutes.
3. `outbound`: replies fail. The message shows why, with Try again. Check the Meta status page.
4. `email`: invitations and password resets do not arrive. Check the SMTP account.

### Disk almost full

`DiskAlmostFull`: a filesystem is over 80% full.

1. `df -h` and `docker system df`.
2. Usual causes: old images (`docker image prune -a` after a deploy), container logs (capped at 250 MB per service in compose), the WAL spool growing because pushes fail (see `BackupFailed`), Prometheus data (30 days).
3. Never delete files under the Postgres volume by hand.

### Backups

`BackupFailed`, `BackupBaseTooOld`, `BackupWalTooOld`, `BackupMetricsMissing`: see `docs/runbooks/restore.md`. `docker compose logs --since 1h backup` shows the rclone error; most often the bucket key expired or the bucket is unreachable. While WAL pushes fail, finished segments wait in the spool and the disk fills: treat a long failure as SEV2 going to SEV1.

### Service down

`TargetDown`: Prometheus cannot scrape `api`, `worker`, `node`, `postgres` or `valkey` for 2 minutes. `PostgresDown` and `ValkeyDown`: the exporter runs, but the service behind it has not answered for a minute.

1. `docker compose ps` and `docker compose logs --since 15m <service>`.
2. API or worker exited: look for a config error at boot (it names the variable) or an out-of-memory kill (`dmesg | tail`). `docker compose up -d <service>`.
3. Postgres down: `docker compose logs postgres`. Do not delete its volume. If the data is damaged, restore (`docs/runbooks/restore.md`).
4. Valkey down: queued jobs are kept (append-only file). Restart it; the API and worker reconnect by themselves. Meanwhile people who are signed in can read their inbox but not send: replies fail with Try again, nobody can sign in, and live updates stop. Customer messages are stored; those Meta does not send again reach the inbox within 10 minutes after Valkey is back.
5. Only an exporter down (`node`, `postgres`, `valkey` job but the service itself works): SEV3, restart the exporter.

## After the incident

Within two working days for SEV1 and SEV2, write a short note in `docs/incidents/YYYY-MM-DD-<slug>.md`: what happened, when it started and ended, how many workspaces were affected, the cause, and the follow-ups (each with an owner). No customer message content or personal data in the note.
