# Deploy and roll back

Production runs on one server from `/srv/setubandh` (`infra/prod/docker-compose.yml`, requirements §15.2). CI builds the images on `main`; `deploy.sh` puts one tag live. Everything here is done by a person with access to the server; nothing in the repository deploys to production by itself.

## First deploy

1. **DNS.** Point `APP_DOMAIN`, `ADMIN_DOMAIN`, `HOOKS_DOMAIN` and `STATUS_DOMAIN` at the server. Caddy gets the certificates itself, so ports 80 and 443 must be open. Close every other port except SSH.
2. **Files.** Copy the contents of `infra/prod/` to `/srv/setubandh/` (compose file, `Caddyfile`, `deploy.sh`, `monitoring/`). The server does not need the repository. Copy them again whenever a release changes `infra/prod/`; `deploy.sh` does not do that.
3. **Environment file.** Create the server's environment file next to the compose file from `env.example` there plus every name in the repository's `.env.example`, and set its mode to 600.
   - Hosts inside Docker: `DATABASE_URL` and `DATABASE_ADMIN_URL` use host `postgres`, `REDIS_URL` uses `valkey`. `API_URL` and `APP_URL` are both `https://APP_DOMAIN`, `HOOKS_URL` is `https://HOOKS_DOMAIN`, `ADMIN_URL` is `https://ADMIN_DOMAIN`.
   - The AI, embeddings, Razorpay and Stripe names belong to later milestones, but the apps refuse to start while one is empty. Put `unused` in each.
   - `ENCRYPTION_KEY` and the two backup crypt secrets also go in the password manager. Without them, channel tokens and backups cannot be read again.
   - Web push needs a VAPID key pair: `npx web-push generate-vapid-keys` on your own machine. Changing it later stops every existing browser subscription.
4. **Registry.** The images are in GitHub's registry. If the packages are private, sign the server in once with a token that can only read packages: `docker login ghcr.io`.
5. **Postgres image.** Set `POSTGRES_IMAGE_TAG` to the same commit SHA as the first release. Change it later only on purpose: it restarts the database.
6. **Deploy** (below), then create the first admin. It asks for the password and prints the authenticator secret once:

   ```bash
   cd /srv/setubandh && docker compose run --rm -it --no-deps api node dist/cli/admin-create.js
   ```

7. **Uptime Kuma: do this straight after the first deploy.** The first person to open `https://STATUS_DOMAIN` creates its admin account. Then add the monitors (`docs/runbooks/incident-response.md`).
8. **Signup.** In Admin › Signup choose who may sign up. For the pilot: invite codes, one per business.
9. **Meta.** Set the callback URL to `https://HOOKS_DOMAIN/webhooks/meta` (`docs/runbooks/meta-webhooks.md`).
10. **Backups.** Check that `docker compose logs backup` shows a finished base backup, then run the restore drill (`docs/runbooks/restore.md`) and write down its result.

## Every deploy

1. CI on `main` is green, and it pushed the images for that commit SHA.
2. Read the release's migrations. They must only add (expand), so the version that is running keeps working while they run. Removing or renaming a column waits for the release after the code stopped using it (contract).
3. Deploy:

   ```bash
   cd /srv/setubandh && TAG=<commit sha> ./deploy.sh
   ```

   It pulls the images, runs the migrations, recreates the API, worker, web and admin containers and waits up to 3 minutes for them to be healthy. "Deployed" means they are. On failure it prints the API and worker logs and the command that goes back, and exits 1.
4. Check: sign in, open a conversation, send a reply from the test workspace. Look at Grafana for 5 minutes: webhook errors, job failures, queue age.

What customers notice: the API is away for a few seconds. Open inboxes stay on screen and catch up, replies in progress finish first (the worker gets 30 seconds), and Meta sends its deliveries again.

## Roll back

The code goes back; the database does not. Because migrations only add, the previous release works on the new schema.

1. Find the previous tag: `deploy.sh` prints it at the end of every deploy, and the image list shows it (`docker images`).
2. Deploy it the same way:

   ```bash
   cd /srv/setubandh && TAG=<previous sha> ./deploy.sh
   ```

3. A migration that failed: migrations run in a transaction, so nothing of it stays. The old release is still running, because the apps are only replaced after the migrations. Fix the migration and deploy again.
4. A release that damaged data: stop the API and the worker, then restore to the minute before (`docs/runbooks/restore.md`, `RECOVERY_TARGET_TIME`). Everything after that minute is lost, so this is the last resort.

## Staging

The `deploy-staging` job in CI runs the same script on a staging server after every push to `main`. It is off until a server exists: set the repository variable `STAGING_ENABLED` to `true` and the secrets `STAGING_HOST`, `STAGING_USER` and `STAGING_SSH_KEY`.
