# syntax=docker/dockerfile:1.7
# Postgres with backups (M1-34, ADR 0013): the production Postgres image plus rclone and the
# backup scripts. Both the `postgres` and the `backup` services run it, so pg_basebackup and the
# restore drill match the database version exactly, and the shared WAL spool and metrics folders
# are owned by postgres whichever container creates the volume first.
#   docker build -t setubandh-postgres infra/prod/backup
FROM rclone/rclone:1.76.1 AS rclone

FROM pgvector/pgvector:pg18
# Debian security fixes newer than the base image (the image scan fails on fixable HIGH/CRITICAL).
# Set APT_UPGRADE=0 only where the Debian mirror is unreachable (the offline drill harness).
ARG APT_UPGRADE=1
RUN if [ "$APT_UPGRADE" = 1 ]; then apt-get update && apt-get -y upgrade && apt-get distclean; fi
# Both services run as postgres (compose `user: postgres`), so the entrypoint never switches user
# and gosu, a Go binary the scan flags, is not needed.
RUN rm /usr/local/bin/gosu
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY --chmod=755 *.sh /usr/local/bin/
# Remotes come only from RCLONE_CONFIG_* environment variables; there is no config file.
ENV RCLONE_CONFIG=/dev/null
RUN install -d -o postgres -g postgres -m 700 /wal-spool \
  && install -d -o postgres -g postgres -m 755 /textfile
