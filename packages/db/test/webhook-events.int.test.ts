import { adminQuery, createTestDatabase, type TestDatabase } from '@setubandh/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  channelRoutes,
  createDatabase,
  eq,
  migrate,
  sql,
  webhookEvents,
  type Database,
} from '../src/index';

// M1-15: webhook_events (platform, monthly partitions) and channel_routes (platform).
describe('webhook_events and channel_routes (requirements §10.4, §11)', () => {
  let testDb: TestDatabase;
  let db: Database;
  const tenant = uuidv7();

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ('${tenant}', 'A', 'a-${tenant}', 'active', 'IN', 'INR', 'Asia/Kolkata')`,
    );
    db = createDatabase(testDb.appUrl);
  }, 120_000);

  afterAll(async () => {
    await db?.close();
    await testDb?.drop();
  });

  it('stores a delivery in the current month partition, readable and markable by the app', async () => {
    const [row] = await db.platform
      .insert(webhookEvents)
      .values({ source: 'meta', payload: { object: 'page', entry: [] } })
      .returning();
    expect(row).toMatchObject({ tenantId: null, externalIds: {}, signatureValid: true });
    const [part] = await adminQuery<{ part: string }>(
      testDb.adminUrl,
      `SELECT tableoid::regclass::text AS part FROM webhook_events WHERE id = '${row!.id}'`,
    );
    const now = new Date();
    const month = `${now.getUTCFullYear()}_${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(part?.part).toBe(`webhook_events_${month}`);
    const updated = await db.platform
      .update(webhookEvents)
      .set({ processedAt: new Date(), error: 'unrouted' })
      .where(eq(webhookEvents.id, row!.id))
      .returning();
    expect(updated[0]?.error).toBe('unrouted');
  });

  it('never lets the app delete deliveries (retention drops partitions as orbit_admin)', async () => {
    for (const statement of [sql`DELETE FROM webhook_events`, sql`TRUNCATE webhook_events`]) {
      const error = await db.platform.execute(statement).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      // Drizzle wraps the driver error; the cause is Postgres' insufficient_privilege.
      expect((error?.cause as { code?: string } | undefined)?.code).toBe('42501');
    }
  });

  it('prepares webhook partitions with the generalised maintenance function', async () => {
    const { rows } = await db.platform.execute<{ created: number }>(
      sql`SELECT app_ensure_monthly_partitions(3) AS created`,
    );
    expect(rows[0]?.created).toBe(0); // the migration already made them
    const parts = await adminQuery<{ n: number }>(
      testDb.adminUrl,
      `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'webhook_events'::regclass`,
    );
    expect(parts[0]?.n).toBe(5); // default + current month + 3 ahead
  });

  it('routes each Meta asset to exactly one workspace, and only to an existing channel', async () => {
    const channelId = uuidv7();
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'Shop', '106540352242922', '{"wabaId":"1"}', 'v1.sealed')`,
      [channelId, tenant],
    );
    const route = {
      externalType: 'wa_phone_number' as const,
      externalId: '106540352242922',
      tenantId: tenant,
      channelId,
    };
    // Written inside the tenant's transaction, as the connect flow does (M1-16).
    await db.withTenant(tenant, null, (tx) => tx.insert(channelRoutes).values(route));
    await expect(db.platform.insert(channelRoutes).values(route)).rejects.toThrow();
    await expect(
      db.platform.insert(channelRoutes).values({ ...route, externalType: 'telegram' as never }),
    ).rejects.toThrow();
    await expect(
      db.platform
        .insert(channelRoutes)
        .values({ ...route, externalType: 'wa_business_account', channelId: uuidv7() }),
    ).rejects.toThrow();
  });

  it('never deletes deliveries younger than a week, whatever is asked', async () => {
    const id = uuidv7();
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO webhook_events (id, source, payload, created_at)
       VALUES ('${id}', 'meta', '{}', now() - interval '6 days')`,
    );
    const { rows } = await db.platform.execute<{ deleted: number }>(
      sql`SELECT app_delete_old_webhook_events(0, 1000) AS deleted`,
    );
    expect(rows[0]!.deleted).toBe(0);
    expect(
      await adminQuery(testDb.adminUrl, `SELECT 1 FROM webhook_events WHERE id = '${id}'`),
    ).toHaveLength(1);
  });

  it('survives Postgres closing its idle connections (a restart), and reports it', async () => {
    const lost: string[] = [];
    const own = createDatabase(testDb.appUrl, { onIdleError: (e) => lost.push(e.message) });
    const { rows } = await own.platform.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await adminQuery(testDb.adminUrl, `SELECT pg_terminate_backend(${rows[0]!.pid})`);
    await expect.poll(() => lost.length).toBe(1);
    // The pool opens a new connection by itself.
    expect((await own.platform.execute(sql`SELECT 1 AS ok`)).rows).toEqual([{ ok: 1 }]);
    await own.close();
  });
});
