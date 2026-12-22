#!/usr/bin/env bash
# Move finished WAL segments from the spool to the off-site bucket (M1-34, ADR 0013).
# archive_command writes each segment as <name>.tmp and renames it, so only whole files move.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

start=$(date +%s)
if rclone move "$WAL_SPOOL" "${REMOTE}wal" --exclude '*.tmp' --no-traverse --log-level ERROR; then
  write_metric wal 1 $(( $(date +%s) - start ))
else
  write_metric wal 0 $(( $(date +%s) - start ))
  log "wal-push: upload failed; segments stay in the spool for the next run"
  exit 1
fi
