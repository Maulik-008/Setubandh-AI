#!/usr/bin/env bash
# Restore a base backup and replay WAL from the bucket (M1-34, ADR 0013; docs/runbooks/restore.md).
#   restore.sh <empty target data dir> [base backup name, default: newest]
# Optional RECOVERY_TARGET_TIME (e.g. '2027-01-05 10:30:00+00') stops replay at that time.
# The restored server does not archive WAL: archive settings live in the production compose
# command, never in the data directory.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

target=${1:?usage: restore.sh <target dir> [base backup]}
name=${2:-$(rclone lsf "${REMOTE}base" | sort | tail -1)}
[ -n "$name" ] || { log "restore: no base backup in the bucket"; exit 1; }
if [ -d "$target" ] && [ -n "$(ls -A "$target")" ]; then
  log "restore: $target is not empty"; exit 1
fi
mkdir -p "$target" && chmod 700 "$target"
log "restore: fetching $name"
rclone cat "${REMOTE}base/$name" | tar -xzf - -C "$target"
mkdir -p "$target/pg_wal"
{
  echo "restore_command = 'rclone copyto ${REMOTE}wal/%f %p --log-level ERROR'"
  echo "recovery_target_action = 'promote'"
  if [ -n "${RECOVERY_TARGET_TIME:-}" ]; then echo "recovery_target_time = '$RECOVERY_TARGET_TIME'"; fi
} >> "$target/postgresql.auto.conf"
touch "$target/recovery.signal"
log "restore: $name ready in $target; start Postgres on it to replay WAL"
