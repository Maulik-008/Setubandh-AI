# Load tests (M1-34)

Two [k6](https://grafana.com/docs/k6/) scripts check the MVP 1 targets in the plan (`docs/plan/01-mvp-1-unified-inbox.md`, M1-34):

| Script | Load | Pass when |
|---|---|---|
| `k6/webhooks.js` | 100 signed WhatsApp deliveries a second for 10 minutes | p99 < 300 ms, failures < 0.1 % |
| `k6/inbox.js` | 300 agents listing their inbox every 1 to 3 s for 10 minutes | list and counts p95 < 300 ms, failures < 0.1 % |

Results go in the spec's Evidence (`docs/specs/m1-34-backups-monitoring-load/spec.md`).

## Run on this machine

Never run these against production. `seed-agents.mjs` refuses `NODE_ENV=production` and deletes earlier load data first.

1. Start the sandbox services, build, then stop the sandbox's own app processes (Ctrl+C on `pnpm sandbox`; the Docker services keep running). The sandbox worker shares Valkey with the load target and would take half the jobs.
   ```bash
   pnpm sandbox
   ```
   ```bash
   pnpm build
   ```
2. Seed 100 workspaces, 300 agents and 20,000 conversations. This writes tokens to `load/out/agents.json` (mode 600; `load/out/` is ignored by git).
   ```bash
   node load/seed-agents.mjs
   ```
3. Start the built API and worker with `NODE_ENV=production` on port 3200 (metrics on 9464 and 9465).
   ```bash
   node load/local-target.mjs
   ```
4. Run each script. `--user` lets k6 read the mode-600 token file. The secret is the sandbox's, not a real one.
   ```bash
   docker run --rm --user "$(id -u)" --network host -v "$PWD/load:/load:ro" -e TARGET=http://127.0.0.1:3200 -e META_APP_SECRET=sandbox-meta-app-secret-not-a-real-secret grafana/k6:1.8.0 run /load/k6/webhooks.js
   ```
   ```bash
   docker run --rm --user "$(id -u)" --network host -v "$PWD/load:/load:ro" -e TARGET=http://127.0.0.1:3200 grafana/k6:1.8.0 run /load/k6/inbox.js
   ```
   Shorter runs: `-e DURATION=1m`, `-e RATE=20` (webhooks), `-e VUS=50` (inbox).
5. While a run goes, watch the worker keep up: `curl -s 127.0.0.1:9465/metrics | grep -E 'queue_oldest_waiting_seconds|webhook_lag'`.

## Against staging

Point `TARGET` at the staging API and pass staging's `META_APP_SECRET` from its secret store, never on a shared screen. Seed staging with a copy of `seed-agents.mjs` pointed at staging's database, which needs the staging admin URL and `JWT_ACCESS_SECRET`. Delete the load workspaces afterwards. Staging timings, not this machine's, are the ones the plan asks for.
