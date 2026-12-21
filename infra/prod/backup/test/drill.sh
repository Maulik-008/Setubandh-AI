#!/usr/bin/env bash
# Run the restore drill locally (M1-34): load the sandbox database (`pnpm sandbox` must be running)
# plus extra messages, take a base backup, write more rows (so replay must come from archived
# WAL), then run restore-drill.sh, which prints its timings.
#   infra/prod/backup/test/drill.sh [extra messages to seed, default 200000]
set -euo pipefail
cd "$(dirname "$0")"
rows=${1:-200000}
dc() { docker compose -f compose.yml "$@"; }
obscure() { docker run --rm rclone/rclone:1.76.1 obscure "$1"; }
DRILL_CRYPT_PASSWORD=$(obscure "drill-password-$RANDOM$RANDOM")
DRILL_CRYPT_SALT=$(obscure "drill-salt-$RANDOM$RANDOM")
export DRILL_CRYPT_PASSWORD DRILL_CRYPT_SALT

dc down -v --remove-orphans > /dev/null 2>&1 || true
dc build -q
dc up -d --wait postgres s3
docker compose -f compose.yml exec -T s3 sh -c 'printf "s3.bucket.create -name drill-backups\n" | weed shell' > /dev/null

psql_src() { dc exec -T -u postgres postgres psql -U orbit_admin -d setubandh -v ON_ERROR_STOP=1 -q "$@"; }
dc exec -T -u postgres postgres psql -U orbit_admin -d setubandh -q -c "create role orbit_app" > /dev/null
docker exec setubandh-sandbox-postgres-1 pg_dump -U orbit_admin -d setubandh --no-owner \
  | dc exec -T -u postgres postgres psql -U orbit_admin -d setubandh -q -o /dev/null > /dev/null
psql_src -f - < seed.sql
psql_src -c "select seed_rows($rows)"
dc up -d backup
until dc exec -T backup sh -c '[ -f /textfile/setubandh_backup_base.prom ]'; do sleep 2; done
dc exec -T backup cat /textfile/setubandh_backup_base.prom | grep -v '^#'
# Rows written after the base backup only reach the restore through archived WAL.
psql_src -c "select seed_rows(5000)"
dc exec -T backup restore-drill.sh
dc exec -T backup cat /textfile/setubandh_backup_wal.prom | grep -v '^#'

# A failed upload must record status 0 and keep the last success time (the alerts read both).
dc stop backup > /dev/null # no background push between the two reads
one() { dc run --rm --no-deps -T "$@"; }
# shellcheck disable=SC2016 # $2 is awk's, not the shell's
before=$(one backup awk '/^setubandh_backup_last_success/ {print $2}' /textfile/setubandh_backup_wal.prom)
one backup sh -c 'echo x > /wal-spool/0000000100000000000000FF'
if one -e RCLONE_CONFIG_OFFSITE_ENDPOINT=http://127.0.0.1:9 backup wal-push.sh; then
  echo "FAIL: wal-push succeeded against an unreachable bucket"; exit 1
fi
after=$(one backup cat /textfile/setubandh_backup_wal.prom)
grep -q 'last_status{kind="wal"} 0' <<< "$after" || { echo "FAIL: status not 0"; exit 1; }
grep -q "last_success_timestamp_seconds{kind=\"wal\"} $before" <<< "$after" \
  || { echo "FAIL: last success time lost"; echo "$after"; exit 1; }
echo "failed upload recorded: status 0, last success kept at $before"
[ -n "${KEEP:-}" ] || dc down -v > /dev/null
