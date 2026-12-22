# Restore Postgres from the backup bucket

Ticket M1-34 (requirements §15.5, ADR 0013). Media lives in R2 and is not part of this restore.

## What exists

- Postgres archives every WAL segment to the `wal-spool` volume; the `backup` service moves the
  spool to the backup bucket every 30 seconds. With `archive_timeout=60`, at most about two minutes
  of writes can be lost (RPO).
- Once a day (`BACKUP_HOUR`, UTC) the `backup` service streams a full `pg_basebackup` to
  `base/<UTC stamp>.tar.gz`. Base backups are kept 30 days, WAL 31 days.
- Everything in the bucket is encrypted client-side by rclone `crypt`. The two crypt secrets
  (`BACKUP_CRYPT_PASSWORD`, `BACKUP_CRYPT_SALT`, stored obscured in the server's environment file)
  must also be in the password manager, unobscured. Without them the backups cannot be read.
- Alerts: `BackupBaseTooOld` (no good base backup for 26 hours), `BackupWalTooOld` (no good WAL
  push for 10 minutes), `BackupFailed` (last run failed). See `infra/prod/monitoring`.

## Monthly drill (requirements §15.5)

Run on the production server (it restores into a throwaway directory inside a one-off container,
and does not touch the live database or the bucket):

```bash
cd /srv/setubandh && docker compose run --rm backup restore-drill.sh
```

It reads row counts and the newest message time from the live database, forces a WAL switch and
push, restores the newest base backup into a temporary data directory, replays WAL from the bucket,
and checks that the restored copy holds at least what it read. Each step is printed with its
elapsed time. Exit code 0 means PASSED. Record the result in the table below.

Locally, `infra/prod/backup/test/drill.sh` runs the same drill against a copy of the sandbox
database and a local S3 store (needs `pnpm sandbox` running). It also checks that a failed upload is
reported as a failed backup.

### Drill log

| Date | Where | Data | Base backup | Fetch and unpack | Replay and promote | Total | Result |
|---|---|---|---|---|---|---|---|
| 2026-12-21 | Local harness (sandbox copy, SeaweedFS S3) | 210,074 messages, 5,020 contacts (about 0.3 GB); 5,000 messages written after the base backup | 3 s | 1 s | 2 s | 3 s from start of drill (51 s for the whole harness, including seeding) | PASSED |
| 2026-12-22 | Local harness with the production Postgres settings (`max_connections=200`), then the real restore into a new volume | 210,074 messages; 5,000 written after the base backup | | | | | PASSED, after two faults were fixed: with the server's settings the drill could not start Postgres, and the restore could not read the bucket |
| | Production | | | | | | |

The local run proves the scripts and the WAL replay (the 5,000 messages written after the base
backup came back from archived WAL). The production timing still has to be recorded: expect the
fetch to scale with database size and bandwidth to R2.

## Real restore (the database is lost or corrupt)

1. **Stop writers, then save the last writes.** Stop the API and worker, and put up the status page
   notice (`docs/runbooks/incident-response.md`). If Postgres still answers, push its last WAL
   before anything else stops; without this, up to a minute of messages is missing from the restore:

   ```bash
   docker compose stop api worker
   docker compose exec postgres psql -U orbit_admin -d setubandh -c "select pg_switch_wal()"
   sleep 5 && docker compose exec backup wal-push.sh
   docker compose stop backup postgres
   ```

   Postgres is already down: still run the `wal-push.sh` line (the spool may hold finished
   segments) before you stop `backup`.
2. **Leave the old volume alone** (`setubandh_pg-data`); it is not deleted by any step here.
3. **Restore into a new volume** (mounted where the image keeps its data, so it gets the right
   owner):

   ```bash
   docker volume create setubandh_pg-data-restored
   docker compose run --rm --no-deps -v setubandh_pg-data-restored:/var/lib/postgresql backup \
     restore.sh /var/lib/postgresql/18/docker
   ```

   To stop at a point in time (for example just before a bad migration), add
   `-e RECOVERY_TARGET_TIME='2027-01-05 10:30:00+00'`. To use an older base backup, pass its name
   (`rclone lsf backup:base` inside the backup container lists them) as the second argument.
   The local harness (`infra/prod/backup/test/drill.sh`) runs these steps too, with the production
   Postgres settings: the restored server must bring back every message.

4. **Point Postgres at it:** in `docker-compose.yml` change the `pg-data` volume of the `postgres`
   service to `pg-data-restored` (declared as `external: true`), then `docker compose up -d postgres`.
   Postgres fetches WAL from the bucket itself (the service has the bucket's settings for this),
   replays it and promotes itself; watch `docker compose logs -f postgres`
   for `database system is ready to accept connections`.
5. **Check it:** row counts and the newest message time look right
   (`docker compose exec postgres psql -U orbit_admin -d setubandh`); run `docker compose run --rm migrate`
   (it is idempotent and sets the `orbit_app` password).
6. **Start everything:** `docker compose up -d`. The backup service starts a new base backup on its
   own if the bucket has none newer; take one by hand anyway
   (`docker compose exec backup base-backup.sh`), because the restored database is on a new timeline.
7. Write down the times in the drill log, and the cause in the incident report.

## Rotating the crypt secrets

New secrets only apply to new uploads, and old backups need the old secrets. To rotate: set the new
values, restart `backup`, take a base backup, keep the old secrets for 31 days (until every old
backup has expired), then delete them.
