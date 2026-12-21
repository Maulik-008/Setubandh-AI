#!/usr/bin/env bash
# Production deploy (M1-34; requirements §15.4). Called by CI as `TAG=<sha> ./deploy.sh` in
# /srv/setubandh. Pulls the tag, runs migrations (expand/contract, so the old code keeps working),
# then recreates the app containers. The database, backups and monitoring are left running.
set -euo pipefail
cd "$(dirname "$0")"
: "${TAG:?set TAG to the image tag (commit SHA)}"
# Persist it, so a later plain `docker compose up -d` keeps this release.
sed -i "s/^TAG=.*/TAG=$TAG/" .env

docker compose pull api worker web admin
docker compose up -d --wait postgres valkey
docker compose run --rm migrate
docker compose up -d --no-deps api worker web admin
docker compose up -d # anything else that is not running yet (first deploy)
docker image prune -f > /dev/null
echo "Deployed $TAG"
