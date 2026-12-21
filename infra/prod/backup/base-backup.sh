#!/usr/bin/env bash
# Daily base backup (M1-34, ADR 0013): pg_basebackup streamed, gzipped and encrypted, straight to
# the bucket. WAL comes from the archive (-X none), so the WAL push keeps running alongside.
# Then base backups older than BACKUP_RETENTION_DAYS (30) and WAL a day older than that go.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

days=${BACKUP_RETENTION_DAYS:-30}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
start=$(date +%s)
log "base-backup: starting $stamp"
if pg_basebackup -D - -Ft -z -X none --checkpoint=fast --label="setubandh-$stamp" \
  | rclone rcat "${REMOTE}base/$stamp.tar.gz" --log-level ERROR; then
  rclone delete "${REMOTE}base" --min-age "${days}d" --log-level ERROR
  rclone delete "${REMOTE}wal" --min-age "$(( days + 1 ))d" --log-level ERROR
  write_metric base 1 $(( $(date +%s) - start ))
  log "base-backup: done $stamp in $(( $(date +%s) - start )) s"
else
  write_metric base 0 $(( $(date +%s) - start ))
  rclone deletefile "${REMOTE}base/$stamp.tar.gz" --log-level ERROR 2>/dev/null || true
  log "base-backup: FAILED $stamp"
  exit 1
fi
