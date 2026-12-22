#!/usr/bin/env node
// Load-test data (M1-34): 100 workspaces, each with an owner and 2 agents (300 people), one
// WhatsApp channel with its webhook route, and 200 conversations with one inbound message each.
// Writes load/out/agents.json (access tokens, workspace ids, phone number ids) for the k6 scripts.
//
//   DATABASE_ADMIN_URL=postgres://... JWT_ACCESS_SECRET=... node load/seed-agents.mjs
//
// For a local or staging database only: it refuses NODE_ENV=production, writes rows you must
// not keep, and signs tokens with the given secret. Run again to replace the earlier load data.
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// pg comes from the workspace (packages/testing depends on it); this folder is not a package.
const pg = createRequire(join(here, '../packages/testing/package.json'))('pg');

const WORKSPACES = Number(process.env.LOAD_WORKSPACES ?? 100);
const CONVERSATIONS = Number(process.env.LOAD_CONVERSATIONS ?? 200);
const AGENTS_PER_WORKSPACE = 3;
// Long enough for a seed and two 10-minute runs; the API checks the signature and expiry only.
const TOKEN_HOURS = 3;

if (process.env.NODE_ENV === 'production') {
  console.error('seed-agents: refusing to run with NODE_ENV=production');
  process.exit(1);
}
const adminUrl = process.env.DATABASE_ADMIN_URL;
const secret = process.env.JWT_ACCESS_SECRET;
if (!adminUrl || !secret) {
  console.error('seed-agents: set DATABASE_ADMIN_URL and JWT_ACCESS_SECRET');
  process.exit(1);
}

/** An access token as the API's TokenService signs it (HS256, issuer and audience). */
function accessToken(userId) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sid: randomUUID(),
    ev: true,
    sub: userId,
    iss: 'setubandh',
    aud: 'setubandh-api',
    iat: now,
    exp: now + TOKEN_HOURS * 3600,
  })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

const client = new pg.Client({ connectionString: adminUrl });
await client.connect();
const started = Date.now();
try {
  await client.query('BEGIN');
  // Earlier load data goes first (cascades to memberships, channels, conversations, messages).
  await client.query(`DELETE FROM tenants WHERE slug LIKE 'load-%'`);
  await client.query(`DELETE FROM users WHERE email LIKE 'load-agent-%@load.test'`);

  await client.query(
    `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
     SELECT gen_random_uuid(), 'Load shop ' || n, 'load-' || n, 'active', 'IN', 'INR', 'Asia/Kolkata'
     FROM generate_series(1, $1) AS n`,
    [WORKSPACES],
  );
  await client.query(
    `INSERT INTO users (id, email, name, email_verified_at)
     SELECT gen_random_uuid(), 'load-agent-' || t.n || '-' || a || '@load.test', 'Agent ' || t.n || '-' || a, now()
     FROM (SELECT substring(slug from 6)::int AS n FROM tenants WHERE slug LIKE 'load-%') t,
          generate_series(1, $1) AS a`,
    [AGENTS_PER_WORKSPACE],
  );
  await client.query(
    `INSERT INTO memberships (id, user_id, tenant_id, role)
     SELECT gen_random_uuid(), u.id, t.id, CASE WHEN split_part(u.email, '-', 4) LIKE '1@%' THEN 'owner' ELSE 'agent' END
     FROM tenants t
     JOIN users u ON u.email LIKE 'load-agent-' || substring(t.slug from 6) || '-%@load.test'
     WHERE t.slug LIKE 'load-%'`,
  );
  await client.query(
    `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
     SELECT gen_random_uuid(), id, 'whatsapp', 'Load WhatsApp', 'load-phone-' || substring(slug from 6), '{}', 'load'
     FROM tenants WHERE slug LIKE 'load-%'`,
  );
  await client.query(
    `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
     SELECT gen_random_uuid(), 'wa_phone_number', c.external_id, c.tenant_id, c.id
     FROM channels c JOIN tenants t ON t.id = c.tenant_id WHERE t.slug LIKE 'load-%'`,
  );
  // One contact and conversation per (workspace, n); activity spread over the last two days.
  await client.query(
    `CREATE TEMP TABLE load_conv ON COMMIT DROP AS
     SELECT gen_random_uuid() AS id, gen_random_uuid() AS contact_id, c.tenant_id, c.id AS channel_id, n,
            now() - (n * interval '13 minutes') AS at
     FROM channels c JOIN tenants t ON t.id = c.tenant_id, generate_series(1, $1) AS n
     WHERE t.slug LIKE 'load-%'`,
    [CONVERSATIONS],
  );
  await client.query(
    `INSERT INTO contacts (id, tenant_id, name, phone_e164)
     SELECT contact_id, tenant_id, 'Customer ' || n, '+9190000' || lpad(n::text, 5, '0') FROM load_conv`,
  );
  await client.query(
    `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status, last_inbound_at,
                                last_activity_at, window_expires_at, last_message_preview, unread_count)
     SELECT id, tenant_id, channel_id, contact_id, CASE WHEN n % 10 = 0 THEN 'resolved' ELSE 'open' END,
            at, at, at + interval '24 hours', 'Hello, is this in stock?', n % 3
     FROM load_conv`,
  );
  await client.query(
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
     SELECT gen_random_uuid(), tenant_id, id, channel_id, 'in', 'contact', 'text',
            '{"type":"text","text":"Hello, is this in stock?"}', at, at
     FROM load_conv`,
  );
  const { rows } = await client.query(
    `SELECT u.id AS user_id, m.tenant_id, c.external_id AS phone_number_id
     FROM memberships m
     JOIN users u ON u.id = m.user_id
     JOIN tenants t ON t.id = m.tenant_id
     JOIN channels c ON c.tenant_id = t.id
     WHERE t.slug LIKE 'load-%' ORDER BY t.slug, u.email`,
  );
  await client.query('COMMIT');
  await client.query('ANALYZE conversations, contacts, messages, memberships, channel_routes');

  const out = join(here, 'out');
  mkdirSync(out, { recursive: true });
  const agents = rows.map((row) => ({
    token: accessToken(row.user_id),
    workspaceId: row.tenant_id,
  }));
  const phoneNumberIds = [...new Set(rows.map((row) => row.phone_number_id))];
  writeFileSync(join(out, 'agents.json'), JSON.stringify({ agents, phoneNumberIds }), {
    mode: 0o600,
  });
  console.log(
    `seed-agents: ${WORKSPACES} workspaces, ${agents.length} agents, ` +
      `${WORKSPACES * CONVERSATIONS} conversations in ${((Date.now() - started) / 1000).toFixed(1)} s ` +
      `-> load/out/agents.json`,
  );
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`seed-agents: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
