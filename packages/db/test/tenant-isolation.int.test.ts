import { adminQuery, createTestDatabase, type TestDatabase } from '@setubandh/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, migrate, tenantIsolationSql, type Database } from '../src/index';

// M1-04 acceptance, proved on a test-only tenant table built with the RLS helper
// (week 1 decision: tenants/users/memberships stay platform scope as in requirements §11.2).

describe('tenant isolation with row-level security (requirements §5.2)', () => {
  let testDb: TestDatabase;
  let db: Database;
  const tenantA = uuidv7();
  const tenantB = uuidv7();
  const user = uuidv7();

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    const appUrl = testDb.appUrl;
    await migrate({ adminUrl: testDb.adminUrl, appUrl });

    // Test-only tenant table, protected exactly like real tenant tables will be.
    const admin = new pg.Client({ connectionString: testDb.adminUrl });
    await admin.connect();
    await admin.query(`
      CREATE TABLE rls_probe (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id),
        body text NOT NULL
      );
      CREATE INDEX rls_probe_tenant_id_idx ON rls_probe (tenant_id);
      ${tenantIsolationSql('rls_probe')}
      GRANT SELECT, INSERT, UPDATE, DELETE ON rls_probe TO orbit_app;
      INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
        VALUES ('${tenantA}', 'A', 'a-${tenantA}', 'active', 'IN', 'INR', 'Asia/Kolkata'),
               ('${tenantB}', 'B', 'b-${tenantB}', 'active', 'IN', 'INR', 'Asia/Kolkata');
      INSERT INTO rls_probe (id, tenant_id, body)
        VALUES ('${uuidv7()}', '${tenantA}', 'a-row'), ('${uuidv7()}', '${tenantB}', 'b-row');
    `);
    await admin.end();

    db = createDatabase(appUrl);
  }, 120_000);

  afterAll(async () => {
    await db?.close();
    await testDb?.drop();
  });

  const probeRows = (q: { execute: Database['platform']['execute'] }) =>
    q.execute<{ body: string; tenant_id: string }>(
      sql`SELECT body, tenant_id FROM rls_probe ORDER BY body`,
    );

  it('returns zero rows from a tenant table when queried outside withTenant', async () => {
    const result = await probeRows(db.platform);
    expect(result.rows).toEqual([]);
  });

  it('returns only the current tenant rows inside withTenant', async () => {
    const rows = await db.withTenant(tenantA, user, async (tx) => (await probeRows(tx)).rows);
    expect(rows).toEqual([{ body: 'a-row', tenant_id: tenantA }]);
  });

  it("fails to insert a row with another tenant's id inside withTenant", async () => {
    await expectRlsViolation(
      db.withTenant(tenantA, user, (tx) =>
        tx.execute(
          sql`INSERT INTO rls_probe (id, tenant_id, body) VALUES (${uuidv7()}, ${tenantB}, 'sneaky')`,
        ),
      ),
    );
  });

  it("cannot move a row to another tenant or touch another tenant's rows", async () => {
    await expectRlsViolation(
      db.withTenant(tenantA, user, (tx) =>
        tx.execute(sql`UPDATE rls_probe SET tenant_id = ${tenantB}`),
      ),
    );
    const deleted = await db.withTenant(tenantA, user, (tx) =>
      tx.execute(sql`DELETE FROM rls_probe WHERE tenant_id = ${tenantB}`),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it('does not leak the tenant setting after the transaction ends', async () => {
    await db.withTenant(tenantA, user, (tx) => probeRows(tx));
    expect((await probeRows(db.platform)).rows).toEqual([]);
  });

  it('exposes the current user id to the database inside withTenant', async () => {
    const rows = await db.withTenant(
      tenantA,
      user,
      async (tx) =>
        (await tx.execute<{ uid: string }>(sql`SELECT app_current_user_id() AS uid`)).rows,
    );
    expect(rows).toEqual([{ uid: user }]);
  });

  it('rejects a tenant id that is not a UUID before touching the database', async () => {
    await expect(db.withTenant("' OR 1=1 --", user, (tx) => probeRows(tx))).rejects.toThrow(
      /tenantId must be a UUID/,
    );
  });

  it('runs as orbit_app, which cannot bypass row-level security', async () => {
    const { rows } = await db.platform.execute<{
      rolname: string;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(sql`SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`);
    expect(rows).toEqual([{ rolname: 'orbit_app', rolbypassrls: false, rolsuper: false }]);
  });

  it('protects every table that has a tenant_id column (guard for future tables)', async () => {
    const tables = await tenantTables(testDb.adminUrl);
    expect(tables).toEqual(expect.arrayContaining(['audit_logs', 'rls_probe']));
    expect(await tenantTableProblems(testDb.adminUrl)).toEqual([]);
  });

  it('AC: the guard fails when a new tenant table lacks RLS', async () => {
    await adminQuery(
      testDb.adminUrl,
      `CREATE TABLE unprotected_probe (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`,
    );
    try {
      expect(await tenantTableProblems(testDb.adminUrl)).toEqual([
        'unprotected_probe: row-level security is not enabled',
        'unprotected_probe: row-level security is not forced',
        'unprotected_probe: no policy compares tenant_id with app_current_tenant_id() in USING and WITH CHECK',
        'unprotected_probe: no index starts with tenant_id',
      ]);
    } finally {
      await adminQuery(testDb.adminUrl, `DROP TABLE unprotected_probe`);
    }
  });

  it("never shows one tenant's rows to another, in every tenant table", async () => {
    for (const table of await tenantTables(testDb.adminUrl)) {
      const seed = SEED_ROW[table];
      expect(seed, `add a seed row for "${table}" to SEED_ROW in this file`).toBeDefined();
      await adminQuery(testDb.adminUrl, seed!(tenantA));
      const count = (tenant: string) =>
        db.withTenant(tenant, user, async (tx) => {
          const { rows } = await tx.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantA}`,
          );
          return rows[0]!.n;
        });
      expect(await count(tenantA), `${table} as tenant A`).toBeGreaterThan(0);
      expect(await count(tenantB), `${table} as tenant B`).toBe(0);
    }
  });

  it('keeps partitions closed to orbit_app (reachable only through the parent)', async () => {
    const rows = await adminQuery<{ partition: string; select: boolean; forced: boolean }>(
      testDb.adminUrl,
      `SELECT c.relname AS partition,
              has_table_privilege('orbit_app', c.oid, 'SELECT') AS select,
              c.relforcerowsecurity AS forced
       FROM pg_inherits i
       JOIN pg_class c ON c.oid = i.inhrelid
       JOIN pg_class p ON p.oid = i.inhparent
       WHERE p.relname IN ('audit_logs', 'platform_audit_logs', 'webhook_events', 'messages')`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(20); // default + current month + 3 ahead, 4 tables
    for (const row of rows)
      expect(row, row.partition).toMatchObject({ select: false, forced: true });
  });
});

/** Drizzle wraps driver errors; the cause must be Postgres' RLS violation (SQLSTATE 42501). */
async function expectRlsViolation(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected the query to be rejected').toBeInstanceOf(Error);
  const cause = (error as Error).cause as { code?: string; message?: string } | undefined;
  expect(cause?.code).toBe('42501');
  expect(cause?.message).toMatch(/row-level security/);
}

/**
 * Platform-scope tables (requirements §11.2) that reference a tenant but are not RLS-protected.
 * They are read before a workspace is chosen (the switcher, the membership check, accepting an
 * invite by token, routing a webhook delivery), and every query on them names the tenant or the
 * asset explicitly (M1-11, M1-15 specs).
 */
const PLATFORM_TABLES_WITH_TENANT_ID = [
  'memberships',
  'invitations',
  'platform_audit_logs',
  'channel_routes',
  'webhook_events',
  // M1-31: admin overrides of a tenant's limits, read and written only by billing and platform-admin.
  'entitlement_overrides',
];

/** One row for tenant `t` in each tenant table, inserted as admin. A new table needs an entry. */
const SEED_ROW: Record<string, (t: string) => string> = {
  message_idempotency_keys: (t) =>
    `INSERT INTO message_idempotency_keys (tenant_id, membership_id, key, message_id, message_created_at) VALUES ('${t}', '${uuidv7()}', 'seed-${uuidv7()}', '${uuidv7()}', now())`,
  rls_probe: (t) =>
    `INSERT INTO rls_probe (id, tenant_id, body) VALUES ('${uuidv7()}', '${t}', 'seed')`,
  files: (t) =>
    `INSERT INTO files (id, tenant_id, purpose, storage_key, filename, mime, size_bytes) VALUES ('${uuidv7()}', '${t}', 'attachment', 'tenants/${t}/attachment/seed-${uuidv7()}', 'seed.pdf', 'application/pdf', 10)`,
  audit_logs: (t) =>
    `INSERT INTO audit_logs (id, tenant_id, actor_type, action) VALUES ('${uuidv7()}', '${t}', 'system', 'test.seed')`,
  channels: (t) => seedChannelSql(t, uuidv7()),
  wa_templates: (t) => {
    const channel = uuidv7();
    return `${seedChannelSql(t, channel)};
      INSERT INTO wa_templates (id, tenant_id, channel_id, name, language, status)
      VALUES ('${uuidv7()}', '${t}', '${channel}', 'order_update', 'en', 'APPROVED')`;
  },
  contacts: (t) =>
    `INSERT INTO contacts (id, tenant_id, name) VALUES ('${uuidv7()}', '${t}', 'Seed')`,
  contact_identities: (t) => {
    const channel = uuidv7();
    const contact = uuidv7();
    return `${seedChannelSql(t, channel)};
      INSERT INTO contacts (id, tenant_id, name) VALUES ('${contact}', '${t}', 'Seed');
      INSERT INTO contact_identities (id, tenant_id, contact_id, channel_type, channel_id, external_id)
      VALUES ('${uuidv7()}', '${t}', '${contact}', 'whatsapp', '${channel}', '${uuidv7()}')`;
  },
  conversations: (t) => seedConversationSql(t, uuidv7(), uuidv7()).sql,
  messages: (t) => {
    const { sql: setup, channel, conversation } = seedConversationSql(t, uuidv7(), uuidv7());
    return `${setup};
      INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at)
      VALUES ('${uuidv7()}', '${t}', '${conversation}', '${channel}', 'in', 'contact', 'text', '{"type":"text","text":"hi"}', now())`;
  },
  message_external_ids: (t) => {
    const channel = uuidv7();
    return `${seedChannelSql(t, channel)};
      INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
      VALUES ('${t}', '${channel}', 'wamid.${uuidv7()}', '${uuidv7()}', now())`;
  },
  notes: (t) => {
    const { sql: setup, conversation } = seedConversationSql(t, uuidv7(), uuidv7());
    return `${setup};
      INSERT INTO notes (id, tenant_id, conversation_id, author_membership_id, body)
      VALUES ('${uuidv7()}', '${t}', '${conversation}', '${uuidv7()}', 'Seed note')`;
  },
  notifications: (t) =>
    `INSERT INTO notifications (id, tenant_id, membership_id, type) VALUES ('${uuidv7()}', '${t}', '${uuidv7()}', 'mention')`,
  home_metrics: (t) =>
    `INSERT INTO home_metrics (tenant_id, open_count, unassigned_count, new_today, first_reply_sample, day, computed_at) VALUES ('${t}', 1, 0, 1, 0, current_date, now())`,
  canned_responses: (t) =>
    `INSERT INTO canned_responses (id, tenant_id, shortcut, body) VALUES ('${uuidv7()}', '${t}', 'thanks', 'Thank you!')`,
  attachments: (t) => {
    const channel = uuidv7();
    return `${seedChannelSql(t, channel)};
      INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind)
      VALUES ('${uuidv7()}', '${t}', '${uuidv7()}', now(), '${channel}', 'image')`;
  },
};

function seedConversationSql(
  t: string,
  channel: string,
  conversation: string,
): { sql: string; channel: string; conversation: string } {
  const contact = uuidv7();
  return {
    channel,
    conversation,
    sql: `${seedChannelSql(t, channel)};
      INSERT INTO contacts (id, tenant_id, name) VALUES ('${contact}', '${t}', 'Seed');
      INSERT INTO conversations (id, tenant_id, channel_id, contact_id)
      VALUES ('${conversation}', '${t}', '${channel}', '${contact}')`,
  };
}

function seedChannelSql(t: string, channel: string): string {
  return `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
    VALUES ('${channel}', '${t}', 'whatsapp', 'Seed', '${uuidv7()}', '{"wabaId":"1"}', 'v1.sealed')`;
}

/** Tenant tables: ordinary or partitioned parents with tenant_id, minus platform-scope ones. */
async function tenantTables(adminUrl: string): Promise<string[]> {
  const rows = await adminQuery<{ table: string }>(
    adminUrl,
    `SELECT c.relname AS table
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> ALL($1)
     ORDER BY c.relname`,
    [PLATFORM_TABLES_WITH_TENANT_ID],
  );
  return rows.map((r) => r.table);
}

/** Every way a tenant table can fall short of requirements §5.2, as readable messages. */
async function tenantTableProblems(adminUrl: string): Promise<string[]> {
  const rows = await adminQuery<{
    table: string;
    rls: boolean;
    forced: boolean;
    policy: boolean;
    indexed: boolean;
  }>(
    adminUrl,
    `SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
            EXISTS (
              SELECT 1 FROM pg_policies p
              WHERE p.schemaname = 'public' AND p.tablename = c.relname
                AND p.qual LIKE '%tenant_id%app_current_tenant_id()%'
                AND p.with_check LIKE '%tenant_id%app_current_tenant_id()%'
            ) AS policy,
            EXISTS (
              SELECT 1 FROM pg_index x
              JOIN pg_attribute ia ON ia.attrelid = c.oid AND ia.attnum = x.indkey[0]
              WHERE x.indrelid = c.oid AND ia.attname = 'tenant_id'
            ) AS indexed
     FROM pg_class c
     WHERE c.oid = ANY (SELECT ('public.' || quote_ident(t))::regclass FROM unnest($1::text[]) t)
     ORDER BY c.relname`,
    [await tenantTables(adminUrl)],
  );
  return rows.flatMap((r) => [
    ...(r.rls ? [] : [`${r.table}: row-level security is not enabled`]),
    ...(r.forced ? [] : [`${r.table}: row-level security is not forced`]),
    ...(r.policy
      ? []
      : [
          `${r.table}: no policy compares tenant_id with app_current_tenant_id() in USING and WITH CHECK`,
        ]),
    ...(r.indexed ? [] : [`${r.table}: no index starts with tenant_id`]),
  ]);
}
