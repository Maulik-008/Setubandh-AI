import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@setubandh/db';
import { META_EVENT_JOB, META_QUEUE } from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import { Queue, QueueEvents, type Job } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { MetaEventProcessor } from '../src/modules/webhooks';

// M1-15: the worker consumes `meta.event` jobs and marks stored deliveries processed.
describe('meta.event processing (M1-15)', () => {
  let app: INestApplicationContext;
  let queue: Queue;
  let events: QueueEvents;
  let testDb: TestDatabase;
  const tenant = uuidv7();

  const insertEvent = async (tenantId: string | null) => {
    const id = uuidv7();
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload)
       VALUES ($1, 'meta', $2, '{"wa_phone_number":["1"]}', '{"object":"whatsapp_business_account","entry":[]}')`,
      [id, tenantId],
    );
    return id;
  };
  const row = async (id: string) =>
    (
      await adminQuery<{ processed_at: Date | null; error: string | null }>(
        testDb.adminUrl,
        'SELECT processed_at, error FROM webhook_events WHERE id = $1',
        [id],
      )
    )[0]!;
  const job = (data: unknown, name = META_EVENT_JOB) =>
    ({ id: 'j1', name, data, attemptsMade: 0 }) as unknown as Job;

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    await adminQuery(
      testDb.adminUrl,
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'A', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `a-${tenant}`],
    );
    // Own Valkey database: other worker tests run on the same container in parallel.
    const env = {
      ...testEnv(),
      NODE_ENV: 'test',
      REDIS_URL: `${inject('valkeyUrl')}/7`,
      DATABASE_URL: testDb.appUrl,
    };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    queue = new Queue(META_QUEUE, { connection: { url: env.REDIS_URL } });
    events = new QueueEvents(META_QUEUE, { connection: { url: env.REDIS_URL } });
    await events.waitUntilReady();
  }, 120_000);

  afterAll(async () => {
    await events?.close();
    await queue?.close();
    await app?.close();
    await testDb?.drop();
  });

  it('AC: marks a delivery with no workspace "unrouted" when its job runs on the queue', async () => {
    const id = await insertEvent(null);
    const queued = await queue.add(META_EVENT_JOB, { webhookEventId: id }, { jobId: id });
    expect(await queued.waitUntilFinished(events, 15_000)).toEqual({
      status: 'processed',
      routed: false,
    });
    const stored = await row(id);
    expect(stored.processed_at).not.toBeNull();
    expect(stored.error).toBe('unrouted');
  });

  it('marks a routed delivery processed without an error', async () => {
    const id = await insertEvent(tenant);
    const processor = app.get(MetaEventProcessor);
    expect(await processor.process(job({ webhookEventId: id }))).toMatchObject({
      status: 'processed',
      routed: true,
    });
    expect(await row(id)).toMatchObject({ error: null });
  });

  it('is idempotent: a second run, even concurrent, changes nothing', async () => {
    const id = await insertEvent(null);
    const processor = app.get(MetaEventProcessor);
    const results = await Promise.all([
      processor.process(job({ webhookEventId: id })),
      processor.process(job({ webhookEventId: id })),
    ]);
    expect(results.filter((r) => r.status === 'processed')).toHaveLength(1);
    const first = (await row(id)).processed_at;
    expect(await processor.process(job({ webhookEventId: id }))).toEqual({
      status: 'already_processed',
    });
    expect((await row(id)).processed_at).toEqual(first);
  });

  it('fails malformed jobs without retrying and skips events that do not exist', async () => {
    const processor = app.get(MetaEventProcessor);
    await expect(processor.process(job({ webhookEventId: 'nope' }))).rejects.toThrow(
      'Invalid meta.event job',
    );
    await expect(processor.process(job({}, 'meta.other'))).rejects.toThrow('Unknown job');
    expect(await processor.process(job({ webhookEventId: uuidv7() }))).toEqual({
      status: 'missing',
    });
  });
});
