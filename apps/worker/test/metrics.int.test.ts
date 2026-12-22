import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { migrate } from '@setubandh/db';
import { CHANNELS_QUEUE, EMAIL_QUEUE, META_EVENT_JOB, META_QUEUE } from '@setubandh/shared';
import { createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import type { Queue } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { WorkerMetrics } from '../src/core/metrics';

const until = async (check: () => Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('timed out');
};

/** The value of the sample `name` whose labels include `labels`, from a scrape; undefined if none. */
function sample(body: string, name: string, labels: Record<string, string> = {}) {
  for (const line of body.split('\n')) {
    const match = /^([a-z_]+)(?:\{(.*)\})? (\S+)$/.exec(line);
    if (!match || match[1] !== name) continue;
    const found = Object.fromEntries(
      [...(match[2] ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
    );
    if (Object.entries(labels).every(([k, v]) => found[k] === v)) return Number(match[3]);
  }
  return undefined;
}

// M1-34: the worker serves queue depth and age, job failures and webhook lag on an internal port.
describe('worker metrics (M1-34)', () => {
  let app: INestApplicationContext;
  let testDb: TestDatabase;
  let base: string;
  const scrape = async () => (await fetch(`${base}/metrics`)).text();

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue({
        ...testEnv(),
        NODE_ENV: 'test',
        REDIS_URL: `${inject('valkeyUrl')}/15`,
        DATABASE_URL: testDb.appUrl,
      })
      .compile();
    app = await moduleRef.init();
    const port = await app.get(WorkerMetrics).listen(0);
    base = `http://127.0.0.1:${port}`;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await testDb?.drop();
  });

  it('lists the metric names, with Node process metrics, only at GET /metrics', async () => {
    const body = await scrape();
    for (const name of [
      'queue_jobs',
      'queue_oldest_waiting_seconds',
      'job_failures_total',
      'meta_send_errors_total',
      'webhook_lag_seconds',
      'process_cpu_seconds_total',
    ]) {
      expect(body).toContain(`# TYPE ${name} `);
    }
    expect(sample(body, 'queue_jobs', { app: 'worker', queue: 'outbound', state: 'active' })).toBe(
      0,
    );
    expect((await fetch(`${base}/`)).status).toBe(404);
  });

  it('shows a waiting job and how long it has waited', async () => {
    const queue = app.get<Queue>(getQueueToken(CHANNELS_QUEUE));
    await queue.pause();
    try {
      await queue.add('metrics.probe', {}, { timestamp: Date.now() - 90_000 });
      const body = await scrape();
      expect(sample(body, 'queue_jobs', { queue: 'channels', state: 'waiting' })).toBe(1);
      const age = sample(body, 'queue_oldest_waiting_seconds', { queue: 'channels' }) ?? 0;
      expect(age).toBeGreaterThanOrEqual(90);
      expect(age).toBeLessThan(120);
    } finally {
      await queue.obliterate({ force: true });
      await queue.resume();
    }
  });

  it('counts a failed job by queue and job name', async () => {
    const queue = app.get<Queue>(getQueueToken(EMAIL_QUEUE));
    await queue.add('not.a.job', {}, { attempts: 1 });
    await until(
      async () =>
        sample(await scrape(), 'job_failures_total', { queue: 'email', name: 'not.a.job' }) === 1,
    );
  });

  it('observes webhook lag from storing to processing, leaving replays out', async () => {
    const queue = app.get<Queue>(getQueueToken(META_QUEUE));
    const count = async () => sample(await scrape(), 'webhook_lag_seconds_count') ?? 0;
    const before = await count();
    // An unknown event finishes as "missing"; stored three seconds before it was processed.
    await queue.add(
      META_EVENT_JOB,
      { webhookEventId: uuidv7() },
      { timestamp: Date.now() - 3_000, attempts: 1 },
    );
    await until(async () => (await count()) === before + 1);
    const body = await scrape();
    expect(sample(body, 'webhook_lag_seconds_bucket', { le: '2' })).toBe(before);
    expect(sample(body, 'webhook_lag_seconds_bucket', { le: '5' })).toBe(before + 1);

    await queue.add(META_EVENT_JOB, { webhookEventId: uuidv7(), replay: true }, { attempts: 1 });
    await until(async () => (await queue.getCompletedCount()) >= 2);
    expect(await count()).toBe(before + 1);
  });
});
