#!/usr/bin/env bash
# Shared helpers for the backup scripts (M1-34, ADR 0013). Sourced, not run.

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# write_metric <kind> <status 1|0> <duration seconds>
# Prometheus textfile metrics for the node exporter; written atomically. The last success time is
# kept from the previous file when this run failed, so the "too old" alert still works.
write_metric() {
  local kind=$1 status=$2 duration=$3
  local dir=${TEXTFILE_DIR:-/textfile}
  local file="$dir/setubandh_backup_${kind}.prom"
  local last_success=0
  [ -d "$dir" ] || return 0
  if [ "$status" = 1 ]; then
    last_success=$(date +%s)
  elif [ -f "$file" ]; then
    last_success=$(awk '/^setubandh_backup_last_success_timestamp_seconds/ {print $2}' "$file")
  fi
  cat > "$file.tmp" <<METRICS
# HELP setubandh_backup_last_status 1 when the last run succeeded, 0 when it failed.
# TYPE setubandh_backup_last_status gauge
setubandh_backup_last_status{kind="$kind"} $status
# HELP setubandh_backup_last_success_timestamp_seconds Unix time of the last successful run.
# TYPE setubandh_backup_last_success_timestamp_seconds gauge
setubandh_backup_last_success_timestamp_seconds{kind="$kind"} ${last_success:-0}
# HELP setubandh_backup_duration_seconds How long the last run took.
# TYPE setubandh_backup_duration_seconds gauge
setubandh_backup_duration_seconds{kind="$kind"} $duration
METRICS
  mv "$file.tmp" "$file"
}

# The Postgres socket shared with the database container (local connections, no password).
export PGHOST=${PGHOST:-/var/run/postgresql}
export PGUSER=${PGUSER:-orbit_admin}
export PGDATABASE=${PGDATABASE:-setubandh}
# Where Postgres's archive_command drops finished WAL segments.
WAL_SPOOL=${WAL_SPOOL:-/wal-spool}
# Bounded retries and timeouts, so a dead bucket fails a run within a minute (the alert says so)
# instead of hanging the loop for many minutes.
export RCLONE_RETRIES=2 RCLONE_LOW_LEVEL_RETRIES=2 RCLONE_CONTIMEOUT=15s RCLONE_TIMEOUT=60s
# The rclone crypt remote over the off-site bucket (RCLONE_CONFIG_BACKUP_* in the environment).
# shellcheck disable=SC2034 # used by the scripts that source this file
REMOTE=${BACKUP_REMOTE:-backup:}
