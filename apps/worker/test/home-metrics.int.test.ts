import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@setubandh/db';
import { HOME_METRICS_JOB } from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import type { Job, Queue } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { HomeMetricsService } from '../src/modules/metrics';
import { PlatformProcessor } from '../src/modules/platform';

// M1-28: Home's four numbers come from a rollup. Hand-counted cases in a workspace on India time,
// where 23:30 UTC yesterday is already today; another workspace's data never counts.
describe('Home metrics rollup (M1-28)', () => {
  let app: INestApplicationContext;
  let testDb: TestDatabase;
  let metrics: HomeMetricsService;
  let processor: PlatformProcessor;
  // 15:30 in Kolkata; the workspace's "today" began at 18:30 UTC on the 19th.
  const NOW = new Date('2026-12-20T10:00:00.000Z');
  const A = uuidv7();
  const B = uuidv7();
  const SUSPENDED = uuidv7();
  const owner = uuidv7();

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);

  async function tenant(id: string, status: string) {
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, $3, 'IN', 'INR', 'Asia/Kolkata')`,
      [id, `shop-${id}`, status],
    );
    const channel = uuidv7();
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'Shop WhatsApp', $3, '{}', 'x')`,
      [channel, id, `phone-${channel}`],
    );
    return channel;
  }

  /** A conversation and its messages: [direction, sender, sent at]. */
  async function conversation(
    tenantId: string,
    channel: string,
    opts: { status?: string; assignee?: string | null },
    messages: Array<['in' | 'out', string, string]>,
  ) {
    const contact = uuidv7();
    const id = uuidv7();
    await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Customer')`, [
      contact,
      tenantId,
    ]);
    await q(
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status, assignee_membership_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, tenantId, channel, contact, opts.status ?? 'open', opts.assignee ?? null],
    );
    for (const [direction, sender, at] of messages) {
      await q(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'text', '{"type":"text","text":"hi"}', $7, $7)`,
        [uuidv7(), tenantId, id, channel, direction, sender, at],
      );
    }
    return id;
  }

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    const chA = await tenant(A, 'active');
    const chB = await tenant(B, 'trialing');
    await tenant(SUSPENDED, 'suspended');
    const user = uuidv7();
    await q(`INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'Owner', 'x')`, [
      user,
      `owner-${user}@test.dev`,
    ]);
    await q(`INSERT INTO memberships (id, user_id, tenant_id, role) VALUES ($1, $2, $3, 'owner')`, [
      owner,
      user,
      A,
    ]);

    // Today in Kolkata (23:30 UTC yesterday), assigned, an agent replied after 4 minutes.
    await conversation(A, chA, { assignee: owner }, [
      ['in', 'contact', '2026-12-19T23:30:00Z'],
      ['out', 'agent', '2026-12-19T23:34:00Z'],
    ]);
    // Yesterday in Kolkata (17:30 IST); a person in Meta's inbox replied after 10 minutes.
    await conversation(A, chA, {}, [
      ['in', 'contact', '2026-12-19T12:00:00Z'],
      ['out', 'outside', '2026-12-19T12:10:00Z'],
    ]);
    // New today and already resolved; only a system message went out, so it has no human reply.
    await conversation(A, chA, { status: 'resolved' }, [
      ['in', 'contact', '2026-12-20T09:00:00Z'],
      ['out', 'system', '2026-12-20T09:00:05Z'],
    ]);
    // Reopened: first message 10 days ago, a new one today. Not new, outside the 7-day median.
    await conversation(A, chA, {}, [
      ['in', 'contact', '2026-12-10T10:00:00Z'],
      ['in', 'contact', '2026-12-20T08:00:00Z'],
      ['out', 'agent', '2026-12-20T08:01:00Z'],
    ]);
    // Eight days old and unanswered.
    await conversation(A, chA, {}, [['in', 'contact', '2026-12-12T10:00:00Z']]);
    // Four days old, an agent replied after 20 minutes.
    await conversation(A, chA, {}, [
      ['in', 'contact', '2026-12-16T10:00:00Z'],
      ['out', 'agent', '2026-12-16T10:20:00Z'],
    ]);
    // Another workspace: must never count in A.
    await conversation(B, chB, {}, [
      ['in', 'contact', '2026-12-20T09:30:00Z'],
      ['out', 'agent', '2026-12-20T09:31:00Z'],
    ]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue({
        ...testEnv(),
        NODE_ENV: 'test',
        REDIS_URL: `${inject('valkeyUrl')}/11`,
        DATABASE_URL: testDb.appUrl,
      })
      .compile();
    app = await moduleRef.init();
    metrics = app.get(HomeMetricsService);
    processor = app.get(PlatformProcessor);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await testDb?.drop();
  });

  it('AC: the tiles match hand counts, in the workspace time zone, for that workspace only', async () => {
    const row = await metrics.compute(A, 'Asia/Kolkata', NOW);
    expect(row).toEqual({
      openCount: 5, // all but the resolved one
      unassignedCount: 4, // open and nobody owns it
      newToday: 2, // 23:30 UTC yesterday and 09:00 UTC today
      medianFirstReplySeconds: 600, // of 240, 600 and 1200
      firstReplySample: 3,
      day: '2026-12-20',
    });
    const [stored] = await q<{ open_count: number; new_today: number; day: string }>(
      `SELECT open_count, new_today, day::text FROM home_metrics WHERE tenant_id = $1`,
      [A],
    );
    expect(stored).toEqual({ open_count: 5, new_today: 2, day: '2026-12-20' });

    expect(await metrics.compute(B, 'Asia/Kolkata', NOW)).toMatchObject({
      openCount: 1,
      newToday: 1,
      medianFirstReplySeconds: 60,
      firstReplySample: 1,
    });
  });

  it('the same instant is still "yesterday" in a time zone behind UTC', async () => {
    // 23:30 UTC on the 19th is 15:30 on the 19th in Los Angeles: not today there (the 20th, 02:00).
    const row = await metrics.compute(A, 'America/Los_Angeles', NOW);
    expect(row.day).toBe('2026-12-20');
    // Today in LA began at 08:00 UTC on the 20th: only the 09:00 UTC conversation is new.
    expect(row.newToday).toBe(1);
  });

  it('a later run rewrites the row instead of adding one', async () => {
    await metrics.compute(A, 'Asia/Kolkata', NOW);
    await metrics.compute(A, 'Asia/Kolkata', new Date(NOW.getTime() + 60_000));
    const rows = await q<{ computed_at: Date }>(
      `SELECT computed_at FROM home_metrics WHERE tenant_id = $1`,
      [A],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.computed_at.toISOString()).toBe('2026-12-20T10:01:00.000Z');
  });

  it('the fan-out queues one job per live workspace, once per 5 minutes, and none for a suspended one', async () => {
    const queue = (processor as unknown as { queue: Queue }).queue;
    const add = vi.spyOn(queue, 'add').mockResolvedValue({} as never);
    await processor.queueHomeMetrics(NOW);
    await processor.queueHomeMetrics(new Date(NOW.getTime() + 60_000));
    const calls = add.mock.calls.map(([name, data, opts]) => ({ name, data, jobId: opts?.jobId }));
    expect(calls.every((c) => c.name === HOME_METRICS_JOB)).toBe(true);
    const tenants = calls.map((c) => (c.data as { tenantId: string }).tenantId);
    expect(new Set(tenants)).toEqual(new Set([A, B]));
    expect(tenants).not.toContain(SUSPENDED);
    // Same bucket, same job ids: BullMQ ignores the repeat.
    expect(calls.slice(0, 2).map((c) => c.jobId)).toEqual(calls.slice(2).map((c) => c.jobId));
    add.mockRestore();
  });

  it('the job refuses bad data and computes a valid one', async () => {
    await expect(
      processor.process({ name: HOME_METRICS_JOB, data: { tenantId: 'nope' } } as Job),
    ).rejects.toThrow('Invalid home metrics job');
    await q(`DELETE FROM home_metrics WHERE tenant_id = $1`, [B]);
    await processor.process({
      name: HOME_METRICS_JOB,
      data: { tenantId: B, timezone: 'Asia/Kolkata' },
    } as Job);
    const rows = await q(`SELECT 1 FROM home_metrics WHERE tenant_id = $1`, [B]);
    expect(rows).toHaveLength(1);
  });
});
