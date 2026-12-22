# 0013. Postgres backups with pg_basebackup, WAL archiving and rclone crypt

- Status: accepted
- Date: 2026-12-21
- Ticket: M1-34 (backups, monitoring, load test)
- Changes: requirements §15.2 note "WAL archiving with WAL-G or pgBackRest"; §15.5 is unchanged

## Context

Requirements §15.5 asks for continuous WAL archiving, a daily base backup to an off-site bucket
kept 30 days, encryption, and a monthly restore drill checked by a script. §15.2 named WAL-G or
pgBackRest as the tool. Neither ships in the Postgres image we run (`pgvector/pgvector:pg18`):
pgBackRest comes from the PGDG apt repository and WAL-G is a separate binary built from Go source.
The plan's acceptance criterion is a restore drill that is actually run and timed.

## Decision

- Postgres archives each WAL segment to a local spool volume (`archive_command` copies it,
  `archive_timeout` 60 s, so the RPO is about two minutes).
- A `backup` service, built from the same Postgres image plus the static `rclone` binary
  (from the official `rclone/rclone` image, pinned), moves spooled WAL to the off-site bucket every
  30 s, and once a day streams `pg_basebackup` (tar, gzip) to it. Everything goes through an rclone
  `crypt` remote, so the bucket only ever holds client-side encrypted data.
- Base backups older than 30 days, and WAL older than the oldest kept base backup, are deleted.
- Each run writes its result as Prometheus textfile metrics; an alert fires when the last good
  backup is older than 26 hours or the last run failed.
- `restore.sh` fetches the newest base backup and replays WAL from the bucket (`restore_command`
  through rclone) into an empty data directory. `restore-drill.sh` does that in a throwaway
  container and checks row counts and the newest message time against the source, timing each
  step.

## Alternatives considered

- **WAL-G:** incremental (delta) backups and parallel transfers. Not chosen now: it needs a Go
  build stage from source (its module path does not allow `go install` at v3), and the image could
  not be built and drilled in the development environment. It is the upgrade path when the
  database grows past what a daily full backup handles comfortably.
- **pgBackRest:** the most complete tool, but needs the PGDG apt repository in our image build and
  its own configuration; more moving parts than the beta needs.
- **Managed Postgres with point-in-time recovery:** off the table while we self-host (ADR 0011).

## Consequences

- Only standard Postgres tools and rclone, all exercised by the drill script.
- Every base backup is a full copy: fine at beta size (a few GB), slower as data grows. Revisit
  when a base backup takes more than 30 minutes or the bucket cost matters.
- The crypt password and salt are as important as the data: they are kept outside the server
  (password manager), per `docs/runbooks/restore.md`.
