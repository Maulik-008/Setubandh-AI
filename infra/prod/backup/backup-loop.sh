#!/usr/bin/env bash
# The backup service's main loop (M1-34, ADR 0013): push WAL every 30 s, and run the base backup
# once a day at BACKUP_HOUR (UTC), or at start when no base backup exists yet.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

hour=${BACKUP_HOUR:-2}
last_day=""
if [ -z "$(rclone lsf "${REMOTE}base" 2>/dev/null)" ]; then
  log "backup-loop: no base backup yet, taking one now"
  base-backup.sh && last_day=$(date -u +%F)
fi
while true; do
  wal-push.sh || true
  if [ "$(date -u +%H)" -eq "$hour" ] && [ "$(date -u +%F)" != "$last_day" ]; then
    # One attempt a day: a failure raises the backup alert instead of retrying all hour.
    base-backup.sh || true
    last_day=$(date -u +%F)
  fi
  sleep 30
done
