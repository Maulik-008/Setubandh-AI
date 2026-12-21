import type { INestApplicationContext } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import * as Sentry from '@sentry/node';
import { migrate } from '@setubandh/db';
import { EMAIL_QUEUE } from '@setubandh/shared';
import {
  createTestDatabase,
  startFakeSentry,
  testEnv,
  type FakeSentry,
  type TestDatabase,
} from '@setubandh/testing';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { initSentry } from '../src/core/sentry';

const SECRET = 'Private Customer Message';

// M1-34: a job that runs out of attempts reaches Sentry once, tagged, without its data (rule 7).
describe('worker job failures to Sentry (M1-34)', () => {
  let app: INestApplicationContext;
  let testDb: TestDatabase;
  let sentry: FakeSentry;
  let queue: Queue;

  beforeAll(async () => {
    sentry = await startFakeSentry();
    initSentry({ SENTRY_DSN: sentry.dsn, SENTRY_RELEASE: 'v-test', NODE_ENV: 'test' });
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue({
        ...testEnv(),
        NODE_ENV: 'test',
        REDIS_URL: `${inject('valkeyUrl')}/6`,
        DATABASE_URL: testDb.appUrl,
      })
      .compile();
    app = await moduleRef.init();
    queue = app.get<Queue>(getQueueToken(EMAIL_QUEUE));
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await Sentry.close(2_000);
    await sentry?.close();
    await testDb?.drop();
  });

  it('reports a job that will not run again, with queue and job tags and no job data', async () => {
    // An unknown job name is refused with UnrecoverableError: final on the first attempt.
    const job = await queue.add('not.a.job', { text: SECRET }, { attempts: 2, backoff: 0 });
    const end = Date.now() + 15_000;
    while (Date.now() < end && (await job.getState()) !== 'failed') {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await job.getState()).toBe('failed');
    await Sentry.flush(2_000);
    const events = sentry.events();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      release: 'v-test',
      tags: { app: 'worker', queue: 'email', job: 'not.a.job', jobId: job.id, attempts: '1' },
    });
    const raw = sentry.items
      .map((item) => item.raw)
      .join('\n')
      .replace(/"(pre_context|post_context)":\[[^\]]*\]/g, '')
      .replace(/"context_line":"(?:[^"\\]|\\.)*"/g, '');
    expect(raw).not.toContain(SECRET);
  });
});
