#!/usr/bin/env node
// Credential-free sandbox: the whole app plus a fake Meta, with no Meta account and no real keys.
//
//   pnpm sandbox          start (services, migrations, fake Meta, api, worker, web, demo users)
//   pnpm sandbox:down     stop the sandbox services (data kept)
//   pnpm sandbox:reset    stop and delete the sandbox data (database, queues, files, fake Meta)
//   pnpm sandbox:admin-code  print the sandbox admin's current 6-digit code (M1-30)
//
// It never reads or writes your .env: every value below is a local, sandbox-only stand-in. The
// API refuses the fake Meta URLs in production (packages/env), so these values cannot leak there.
// See docs/guides/sandbox.md.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SANDBOX_ENV, SANDBOX_PORTS, sandboxVapid } from './sandbox-env.mjs';

const root = resolve(import.meta.dirname, '..');
const stateDir = join(root, '.sandbox');
const command = process.argv[2] ?? 'up';

const DEMO_USERS = {
  owner: {
    name: 'Sana Owner',
    email: 'owner@sandbox.test',
    password: 'Sandbox-Owner-2026!',
    workspaceName: 'Demo Boutique',
    acceptedTerms: true,
  },
};

const env = { ...process.env, ...SANDBOX_ENV, FORCE_COLOR: '1' };
const composeArgs = [
  'compose',
  '-p',
  'setubandh-sandbox',
  '-f',
  'infra/docker/docker-compose.dev.yml',
  '-f',
  'infra/docker/docker-compose.sandbox.yml',
];

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { cwd: root, env, stdio: 'inherit', ...options });
  if (result.status !== 0) {
    process.stderr.write(`\nSandbox: "${cmd} ${args.join(' ')}" failed.\n`);
    process.exit(result.status ?? 1);
  }
}

const say = (text) => process.stdout.write(`\x1b[1m[sandbox]\x1b[0m ${text}\n`);

if (command === 'down') {
  run('docker', [...composeArgs, 'down']);
  process.exit(0);
}

if (command === 'reset') {
  run('docker', [...composeArgs, 'down', '--volumes']);
  if (existsSync(stateDir)) rmSync(stateDir, { recursive: true, force: true });
  say('Sandbox data deleted.');
  process.exit(0);
}

/** The API's config needs the push keys too, so set them before any command that runs it. */
function useSandboxVapid() {
  mkdirSync(stateDir, { recursive: true });
  const vapid = sandboxVapid(stateDir);
  env.VAPID_PUBLIC_KEY = vapid.publicKey;
  env.VAPID_PRIVATE_KEY = vapid.privateKey;
}

if (command === 'admin-code') {
  useSandboxVapid();
  run('pnpm', ['--silent', '--filter', '@setubandh/api', 'sandbox:admin', '--code']);
  process.exit(0);
}

if (command !== 'up') {
  process.stderr.write('Usage: node scripts/sandbox.mjs [up|down|reset|admin-code]\n');
  process.exit(1);
}

useSandboxVapid();

say('Starting services (Postgres, Valkey, S3, Mailpit) on sandbox ports...');
run('docker', [...composeArgs, 'up', '-d', '--wait']);
run('docker', [...composeArgs, 'run', '--rm', 's3-init']);

say('Applying migrations...');
run('pnpm', ['--filter', '@setubandh/db', 'db:migrate']);

const children = [];
function start(name, cmd, args, extraEnv = {}) {
  // Own process group, so stopping kills the app and not only its pnpm wrapper.
  const child = spawn(cmd, args, {
    cwd: root,
    env: { ...env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const prefix = `\x1b[2m${name.padEnd(6)}|\x1b[0m `;
  const pipe = (stream, out) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) out.write(`${prefix}${line}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!stopping) {
      say(`${name} exited with code ${code}; stopping the sandbox.`);
      stop(1);
    }
  });
  children.push(child);
  return child;
}

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  say(
    'Stopped. Services keep running; `pnpm sandbox:down` stops them, `pnpm sandbox:reset` wipes the data.',
  );
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

start('meta', 'pnpm', ['--filter', '@setubandh/meta-sandbox', 'start'], {
  SANDBOX_META_PORT: String(SANDBOX_PORTS.meta),
  SANDBOX_STATE_DIR: join(stateDir, 'meta'),
});
start('api', 'pnpm', ['--filter', '@setubandh/api', 'dev']);
start('worker', 'pnpm', ['--filter', '@setubandh/worker', 'dev']);
start('web', 'pnpm', [
  '--filter',
  '@setubandh/web',
  'exec',
  'vite',
  '--port',
  String(SANDBOX_PORTS.web),
  '--strictPort',
]);
start('admin', 'pnpm', [
  '--filter',
  '@setubandh/admin',
  'exec',
  'vite',
  '--port',
  String(SANDBOX_PORTS.admin),
  '--strictPort',
]);

async function waitFor(url, what, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${what} did not start within ${timeoutMs / 1000} s (${url})`);
}

/** The demo platform admin (M1-30), with a fixed TOTP secret; created once. */
function ensureSandboxAdmin() {
  const result = spawnSync('pnpm', ['--silent', '--filter', '@setubandh/api', 'sandbox:admin'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`Seeding the sandbox admin failed: ${result.stderr}`);
  return result.stdout.trim().split('\n').at(-1);
}

/** Sign the demo owner up through the real API and confirm the email from Mailpit. */
async function ensureDemoOwner() {
  const api = SANDBOX_ENV.API_URL;
  const owner = DEMO_USERS.owner;
  const login = await fetch(`${api}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: owner.email, password: owner.password }),
  });
  if (login.ok) return 'existing';
  const signup = await fetch(`${api}/v1/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...owner, timezone: 'Asia/Kolkata' }),
  });
  if (!signup.ok) throw new Error(`Demo signup failed with HTTP ${signup.status}`);
  const mailpit = `http://127.0.0.1:${SANDBOX_PORTS.mailpit}`;
  for (let attempt = 0; attempt < 30; attempt++) {
    const search = await (
      await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${owner.email}`)}`)
    ).json();
    const id = search.messages?.[0]?.ID;
    if (id) {
      const message = await (await fetch(`${mailpit}/api/v1/message/${id}`)).json();
      const token = /verify\?token=([A-Za-z0-9_-]+)/.exec(message.Text ?? '')?.[1];
      if (!token) throw new Error('The verification email had no link');
      const verified = await fetch(`${api}/v1/auth/verify-email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!verified.ok)
        throw new Error(`Verifying the demo email failed with HTTP ${verified.status}`);
      return 'created';
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('The verification email did not arrive in Mailpit');
}

try {
  await waitFor(`http://127.0.0.1:${SANDBOX_PORTS.meta}/health`, 'Meta sandbox');
  await waitFor(`${SANDBOX_ENV.API_URL}/health/ready`, 'API');
  await waitFor(SANDBOX_ENV.APP_URL, 'Web app');
  await waitFor(SANDBOX_ENV.ADMIN_URL, 'Admin app');
  // The admin step also opens signup on a fresh sandbox, so it runs before the demo signup.
  const admin = ensureSandboxAdmin();
  const owner = await ensureDemoOwner();
  say(
    [
      '',
      '\x1b[1mSandbox ready\x1b[0m (no Meta account or real keys used)',
      `  App                 ${SANDBOX_ENV.APP_URL}`,
      `  Sign in             ${DEMO_USERS.owner.email} / ${DEMO_USERS.owner.password} (${owner})`,
      `  Admin               ${SANDBOX_ENV.ADMIN_URL}`,
      `  Admin sign in       admin@sandbox.test / Sandbox-Admin-2026! (${admin})`,
      `  Admin code          pnpm sandbox:admin-code, or TOTP secret KRSXG5CTMVRXEZLUKNSXG5CTMVRXEZLU`,
      `  Customer simulator  http://localhost:${SANDBOX_PORTS.meta}/`,
      `  Emails (Mailpit)    http://localhost:${SANDBOX_PORTS.mailpit}/`,
      `  API docs            ${SANDBOX_ENV.API_URL}/v1/docs`,
      '',
      '  Try it: Settings › Channels › Connect WhatsApp, then send a message from the simulator.',
      '  Ctrl+C stops the apps.',
      '',
    ].join('\n'),
  );
} catch (error) {
  say(`Could not finish starting: ${error instanceof Error ? error.message : String(error)}`);
  stop(1);
}
