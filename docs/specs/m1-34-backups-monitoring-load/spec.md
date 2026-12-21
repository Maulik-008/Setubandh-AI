# M1-34 Backups, monitoring, load test

Status: done (production-size drill and load runs pending the server)

Plan: `docs/plan/01-mvp-1-unified-inbox.md` M1-34. Requirements: §14.1 (performance targets),
§14.2 (availability), §14.6 (observability), §15.2 (production topology), §15.5 (backups).
Decision: ADR 0013 (backup tooling).

## Scope

In:

- Production Compose file for one server (§15.2): edge Caddy, API, worker, Postgres, Valkey,
  backup, and the monitoring services.
- Backups: WAL archiving and a daily base backup to an off-site bucket, encrypted client-side,
  kept 30 days; restore and drill scripts; `docs/runbooks/restore.md`.
- Metrics: Prometheus metrics from the API and worker on an internal port; exporters for Postgres,
  Valkey and the host; Prometheus with alert rules; Alertmanager email; Grafana with a provisioned
  dashboard; Uptime Kuma.
- Alerts from the plan: queue age over 60 s, webhook 5xx, disk over 80%, backup failure (plus API
  or worker down).
- Sentry for the API, worker and both apps, on only when a DSN is set, with bodies, tokens and
  cookies stripped.
- k6 scripts for webhook ingress and the inbox list, with a seed script for 300 agents.
- `docs/runbooks/incident-response.md` (listed for M1-34 in the runbook index).

Out:

- Renting the production server, DNS, the real R2 backup bucket and the real Sentry project
  (deployment).
- A staging restore drill (needs staging, Q-08). The drill runs here against the sandbox's local S3.
- Per-channel outbound limits (recorded in the M1-33 ASVS review).

## Design

### Production Compose (`infra/prod/`)

- `docker-compose.yml` uses the CI images (`ghcr.io/<owner>/setubandh-{api,worker,web,admin}:${TAG}`).
- Edge `caddy` terminates TLS for four hosts from env (`APP_DOMAIN`, `ADMIN_DOMAIN`, `API_DOMAIN`,
  `HOOKS_DOMAIN`), proxies to the `web` and `admin` containers and to `api`. `/metrics` is never
  routed.
- `postgres` (`pgvector/pgvector:pg18`) with `archive_mode=on`, the spool volume and
  `archive_timeout=60`. `valkey` with AOF and `noeviction`.
- Secrets in `/srv/setubandh/.env` (mode 600), never in the file. `deploy.sh` pulls the tag,
  runs migrations, then restarts `api` and `worker` (the CI job already calls it).

### Backups (`infra/prod/backup/`, ADR 0013)

- Image: `pgvector/pgvector:pg18` plus `rclone` copied from `rclone/rclone:1.76.1`.
- Remotes from env only: `RCLONE_CONFIG_OFFSITE_*` (S3, R2 in production) and
  `RCLONE_CONFIG_BACKUP_TYPE=crypt` over `offsite:<bucket>/postgres`.
- `backup-loop.sh` (the service command): every 30 s `wal-push.sh` moves spooled WAL to
  `backup:wal/`; once a day at `BACKUP_HOUR` UTC `base-backup.sh` streams
  `pg_basebackup -Ft -z -X none -D -` to `backup:base/<UTC stamp>.tar.gz`, then prunes.
- Each run writes `setubandh_backup_last_success_timestamp_seconds`,
  `setubandh_backup_last_status` and `setubandh_backup_duration_seconds` (labels `kind=base|wal`)
  to the node exporter's textfile folder.
- `restore.sh <target dir>`: newest (or named) base backup, `restore_command` through rclone,
  `recovery.signal`, optional `RECOVERY_TARGET_TIME`.
- `restore-drill.sh`: restores into a throwaway Postgres container, waits for recovery to end,
  compares per-table row counts and `max(messages.created_at)` with values read from the source at
  drill start, prints the time of each step, exits non-zero on any mismatch.

### Metrics

- `prom-client` (Apache-2.0) in API and worker, served by a small HTTP server on `METRICS_PORT`
  (internal network only). Empty turns it off, because local dev runs both apps on one host; the
  production compose file sets 9464 for both containers.
- API: `http_request_duration_seconds` histogram (`method`, `route` template, `status_class`).
- Worker: `queue_jobs{queue,state}` and `queue_oldest_waiting_seconds{queue}` read on scrape,
  `job_failures_total{queue,name}`, `meta_send_errors_total{channel_type,code}`,
  `webhook_lag_seconds` histogram (receipt to processed).
- Both: Node process metrics.
- `prometheus/alerts.yml` with `promtool` unit tests (`alerts.test.yml`) run in CI (job
  `ops-config`, with `amtool` and `shellcheck`). Rules: `QueueBacklog`, `WebhookErrors`,
  `DiskAlmostFull`, `BackupFailed`, `BackupBaseTooOld`, `BackupWalTooOld`, `BackupMetricsMissing`,
  `TargetDown`.
- Alertmanager emails `ALERT_EMAIL_TO`. It cannot expand environment variables, so
  `alertmanager/start.sh` fills the SMTP settings in from the environment at start.
- Grafana: provisioned Prometheus datasource and one dashboard (HTTP latency and errors, queue
  depth and age, job failures, Meta send errors, webhook lag, DB connections, Valkey memory, disk).
- Uptime Kuma: container only; monitors and status page are set in its UI (listed in the runbook).

### Sentry

- `@sentry/node` in API and worker, `@sentry/react` in web and admin (MIT), only when a DSN is set.
  The API reports unexpected (5xx) errors from the error filter; the worker reports a job once it
  will not run again (tags: queue, job name and id, attempts; never job data).
- Sentry 11 collects bodies, headers and query strings by default: every app passes the shared
  `SENTRY_DATA_COLLECTION` (all of it off, three harmless request headers kept) and the shared
  `scrubSentryEvent` / `scrubSentryBreadcrumb` (`packages/shared/src/sentry-scrub.ts`) as
  `beforeSend` / `beforeBreadcrumb`: no bodies, cookies, auth headers, query strings or user fields
  but the id; failed-query parameters cut; database error messages (Postgres puts row values in
  them) replaced by type and SQLSTATE code; console breadcrumbs dropped.
- `@sentry/node` lists its bundler plugins as a dependency, which pull in the Sentry CLI
  (FSL-1.1, not open source) and a native parser. A pnpm override leaves them out; only the
  bundler subpaths use them (ADR 0011 keeps the runtime on open source licences).
- The browser apps read the DSN at run time from a `<meta>` tag that the app's Caddy fills from
  `SENTRY_DSN` (Caddy `templates` on `index.html`); the Sentry client is a separate chunk loaded
  only then. CSP `connect-src` adds `{$SENTRY_ORIGIN}`. `SENTRY_RELEASE` (the image tag in
  production) tags every app's events.

### Load test (`load/`)

- `seed-agents.mjs`: on the sandbox database (admin URL and `JWT_ACCESS_SECRET` from the sandbox env),
  creates 100 workspaces with 3 agents each and 200 conversations per workspace, and writes access
  tokens to a file the inbox script reads. Refuses to run when `NODE_ENV=production`.
- `k6/webhooks.js`: constant arrival rate 100/s for 10 minutes of signed Meta payloads;
  thresholds `http_req_duration p(99)<300`, `http_req_failed rate<0.001`.
- `k6/inbox.js`: 300 VUs, each an agent listing the inbox with 1 to 3 s pauses (realistic, under
  the per-user limit); threshold `p(95)<300`.
- `local-target.mjs`: the built API and worker with `NODE_ENV=production` on the sandbox's Postgres
  and Valkey (API :3200, metrics :9464/:9465), so the numbers are not a dev server's.
- Run with the `grafana/k6:1.8.0` image; `load/README.md` has the steps.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| Restore drill completed and timed, runbook updated | `restore-drill.sh` run here against the sandbox (seeded data, local S3), timings in Evidence and in `docs/runbooks/restore.md`. |
| 100 webhooks/s for 10 min, p99 ack under 300 ms | `k6/webhooks.js` run here against the sandbox API; result in Evidence. The production-size run waits for the server. |
| Inbox list p95 under 300 ms with 300 agents | `k6/inbox.js` with the seeded 300 agents; result in Evidence. |
| Alerts: queue age, webhook 5xx, disk, backup failure | `promtool test rules` on `alerts.test.yml` (CI and here). |
| Metrics exposed and not public | API and worker tests: `/metrics` on the metrics port lists the metric names; the API's public port answers 404 for `/metrics`. |
| Sentry scrubs data | Unit tests of the `beforeSend` scrubbers (API and web). |
| Backup metrics | The drill run shows the textfile metrics written with status 1; a failed upload writes status 0 (script test). |

## Not verifiable here

- The drill and load runs on the production-size server and staging.
- Real R2 bucket, real Sentry project, Uptime Kuma monitors, alert email delivery.

## Evidence

Machine: this container, 4 vCPU (Xeon 2.3 GHz), 15 GB RAM, everything on one host (Postgres 18,
Valkey 8.1, API, worker and k6 together), so the numbers include k6 competing for the CPU.
Data: 100 workspaces, 300 agents, 30,020 conversations, 85,175 messages at the end.

| Run | Load | Result | Threshold |
|---|---|---|---|
| Restore drill (`restore-drill.sh`) | 210,074 messages, WAL replay of 5,000 later writes | 3 s from drill start, PASSED (`docs/runbooks/restore.md`) | completed and timed |
| `k6/webhooks.js` | 100/s for 10 min, 60,001 signed deliveries | p99 7.63 ms, p95 5.08 ms, max 46 ms; 0 failed; 60,001 stored in `webhook_events` and filed as messages; 0 worker job failures | p99 < 300 ms, failed < 0.1 % |
| `k6/inbox.js` | 300 agents for 10 min after a 30 s ramp, 122,667 requests (194/s) | list p95 13.34 ms (p99 21.4 ms); counts p95 10.58 ms; 0 failed, no rate-limit refusals | p95 < 300 ms |

Worker during the webhook run (`queue_oldest_waiting_seconds{queue="meta"}` every 10 s): a backlog
grew in the first minute to 1,495 jobs and 15 s, drained by 2 minutes, then stayed under 0.2 s to
the end. `webhook_lag_seconds`: 70 % under 50 ms, all under 30 s. The early backlog is the first
message from each new sender (contact and conversation creation), which the single `meta` worker
at concurrency 1 handles at about 75 a second; repeat senders go faster than 100 a second. This
stays under the 60 s `QueueBacklog` alert, but a launch-day burst of only new customers above
about 75 a second would build a queue. If production shows that, run a second worker replica
(the inbound writes take a Postgres advisory lock per channel and sender, so two workers do not
create duplicate contacts or conversations).

## Decisions

- The production compose, backups, alerting and dashboards are config in `infra/prod/`, checked by
  the CI `ops-config` job; the real server, R2, Sentry project and SMTP are not reachable here.
- Load numbers come from the built apps in production mode, not the dev servers; the sandbox's own
  app processes must be stopped first because their worker shares Valkey.
- k6 stays a Docker image, not a dependency.
