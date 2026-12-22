#!/usr/bin/env node
// A production-like load target on this machine (M1-34): the built API and worker
// (`pnpm build` first) with NODE_ENV=production and JSON logs, on the sandbox's Postgres and
// Valkey (`pnpm sandbox` running). API on :3200, metrics on :9464 (API) and :9465 (worker).
// Logs go to load/out/{api,worker}.log. Ctrl+C stops both.
//
// Meta is never called: the load scripts send WhatsApp text messages and list the inbox, which
// need no Graph API. The Meta URLs are the real defaults, as production requires.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SANDBOX_ENV, sandboxVapid } from '../scripts/sandbox-env.mjs';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'load', 'out');
mkdirSync(out, { recursive: true });
const vapid = sandboxVapid(join(root, '.sandbox'));
const API_PORT = 3200;

const env = {
  PATH: process.env.PATH,
  ...SANDBOX_ENV,
  NODE_ENV: 'production',
  API_URL: `http://127.0.0.1:${API_PORT}`,
  HOOKS_URL: `http://127.0.0.1:${API_PORT}`,
  META_GRAPH_BASE_URL: '',
  META_SDK_URL: '',
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
};

const children = [
  ['api', 'apps/api/dist/main.js', '9464'],
  ['worker', 'apps/worker/dist/main.js', '9465'],
].map(([name, entry, metricsPort]) => {
  const log = createWriteStream(join(out, `${name}.log`));
  const child = spawn(process.execPath, ['--enable-source-maps', join(root, entry)], {
    cwd: root,
    env: { ...env, METRICS_PORT: metricsPort },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on('exit', (code) => {
    process.stdout.write(`[local-target] ${name} exited (${code})\n`);
    process.exit(code ?? 1);
  });
  return child;
});

for (let i = 0; i < 60; i++) {
  const ready = await fetch(`http://127.0.0.1:${API_PORT}/health/ready`)
    .then((r) => r.ok)
    .catch(() => false);
  if (ready) break;
  await new Promise((r) => setTimeout(r, 500));
}
process.stdout.write(`[local-target] ready: API http://127.0.0.1:${API_PORT}, logs in load/out\n`);

const stop = () => {
  for (const child of children) child.kill('SIGTERM');
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
