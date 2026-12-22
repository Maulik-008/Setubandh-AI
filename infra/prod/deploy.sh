#!/usr/bin/env bash
# Production deploy (M1-34; requirements §15.4; docs/runbooks/deploy-and-rollback.md). Called by CI
# as `TAG=<sha> ./deploy.sh` in /srv/setubandh. Pulls the tag, runs migrations (expand/contract, so
# the old code keeps working), recreates the app containers and waits until they are healthy. The
# database, backups and monitoring are left running. Exits 1 when the new release is not healthy.
set -euo pipefail
cd "$(dirname "$0")"
: "${TAG:?set TAG to the image tag (commit SHA)}"
export TAG
previous=$(sed -n 's/^TAG=//p' .env)
apps=(api worker web admin)

docker compose pull "${apps[@]}"
docker compose up -d --wait postgres valkey
docker compose run --rm migrate
if ! docker compose up -d --no-deps --wait --wait-timeout 180 "${apps[@]}"; then
  docker compose ps "${apps[@]}" >&2
  docker compose logs --tail 40 api worker >&2
  echo "FAILED: $TAG is not healthy, and it is what is running now." >&2
  [ -z "$previous" ] || echo "Go back with: TAG=$previous ./deploy.sh" >&2
  exit 1
fi
# Persist it only now, so a later plain `docker compose up -d` never brings back a release that did
# not start.
grep -q '^TAG=' .env || echo 'TAG=' >> .env
sed -i "s/^TAG=.*/TAG=$TAG/" .env
docker compose up -d # anything else that is not running yet (first deploy)
docker image prune -f > /dev/null
echo "Deployed $TAG${previous:+ (before: $previous)}"
