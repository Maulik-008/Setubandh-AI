#!/usr/bin/env bash
# Monthly restore drill (M1-34; requirements §15.5; docs/runbooks/restore.md).
# Run inside the backup service: `docker compose run --rm backup restore-drill.sh`.
#  1. Read row counts and the newest message time from the live database.
#  2. Switch WAL and push it, so everything read in step 1 is in the bucket.
#  3. Restore the newest base backup into a throwaway data dir and replay WAL.
#  4. The restored copy must hold at least what step 1 saw. Prints the time of each step.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

TABLES="tenants users memberships contacts conversations messages webhook_events audit_logs"
work=$(mktemp -d /tmp/drill.XXXXXX)
port=${DRILL_PORT:-5499}
t0=$(date +%s)
step() { log "drill: $1 (+$(( $(date +%s) - t0 )) s)"; }

stats() { # stats <psql args...>: "table count" lines, then "newest <epoch>"
  for t in $TABLES; do echo "$t $(psql "$@" -Atqc "select count(*) from $t")"; done
  echo "newest $(psql "$@" -Atqc "select coalesce(extract(epoch from max(created_at))::bigint, 0) from messages")"
}

stats > "$work/source.txt"
step "read the live database"
psql -Atqc "select pg_switch_wal()" > /dev/null
for _ in $(seq 1 30); do # wait for archive_command to hand the switched segment to the spool
  [ "$(psql -Atqc "select last_archived_wal >= pg_walfile_name(pg_current_wal_lsn() - 1) from pg_stat_archiver")" = t ] && break
  sleep 1
done
wal-push.sh
step "switched and pushed WAL"

restore.sh "$work/data" > "$work/restore.log"
step "fetched and unpacked the base backup $(rclone lsf "${REMOTE}base" | sort | tail -1)"

# hot_standby=off: with it on, Postgres pauses the replay for good when max_connections here is lower
# than on the live server (production raises it). Nothing reads the copy before it is promoted.
pg_ctl -D "$work/data" -o "-p $port -k $work -c listen_addresses='' -c archive_mode=off -c hot_standby=off" -l "$work/pg.log" -w -t 3600 start > /dev/null
for _ in $(seq 1 3600); do
  [ "$(psql -h "$work" -p "$port" -Atqc 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && break
  sleep 1
done
step "replayed WAL and promoted"

stats -h "$work" -p "$port" > "$work/restored.txt"
pg_ctl -D "$work/data" -m fast -w stop > /dev/null
failed=0
while read -r name want; do
  got=$(awk -v n="$name" '$1 == n {print $2}' "$work/restored.txt")
  if [ "${got:-0}" -lt "$want" ]; then log "drill: MISMATCH $name restored=$got live=$want"; failed=1
  else log "drill: ok $name restored=$got live=$want"; fi
done < "$work/source.txt"
step "compared"
total=$(( $(date +%s) - t0 ))
rm -r "$work"
if [ "$failed" = 1 ]; then log "drill: FAILED after $total s"; exit 1; fi
log "drill: PASSED in $total s"
