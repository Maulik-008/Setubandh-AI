#!/bin/sh
# Create the local S3 bucket named in .env (S3_BUCKET). Idempotent: an existing bucket is fine.
set -eu
existing=$(echo "s3.bucket.list" | weed shell -master=s3:9333 2>/dev/null || true)
if printf '%s\n' "$existing" | grep -Eq "^[[:space:]]*${BUCKET}([[:space:]]|$)"; then
  echo "bucket ${BUCKET} ready (already existed)"
  exit 0
fi
# The listing can come back empty while the master is still starting, so "already exists" from
# the create is fine too.
if ! out=$(echo "s3.bucket.create -name ${BUCKET}" | weed shell -master=s3:9333 2>&1); then
  printf '%s\n' "$out" | grep -q "already exists" || { printf '%s\n' "$out" >&2; exit 1; }
fi
printf '%s\n' "$out" | grep -q "already exists" && echo "bucket ${BUCKET} ready (already existed)" && exit 0
echo "bucket ${BUCKET} ready"
