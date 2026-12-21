import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import * as Sentry from '@sentry/node';
import { startFakeSentry, type FakeSentry } from '@setubandh/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initSentry } from '../src/core/sentry';
import { bootApi } from './support/app';

// M1-34: an unexpected API error reaches Sentry, scrubbed (rule 7), with the release and app tags.
describe('API errors to Sentry', () => {
  let app: NestFastifyApplication;
  let sentry: FakeSentry;

  beforeAll(async () => {
    sentry = await startFakeSentry();
    initSentry({ SENTRY_DSN: sentry.dsn, SENTRY_RELEASE: 'v-test', NODE_ENV: 'test' });
    app = await bootApi();
  });
  afterAll(async () => {
    await app.close();
    await Sentry.close(2_000);
    await sentry.close();
  });

  it('is off without a DSN', () => {
    expect(initSentry({ SENTRY_DSN: '', SENTRY_RELEASE: '', NODE_ENV: 'test' })).toBe(false);
  });

  it('sends a 5xx without the query parameters, body, auth header or query string', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/test/query-crash?q=Private%20Search',
      headers: { authorization: 'Bearer eyJ-secret-token', cookie: 'refresh=cookie-secret' },
    });
    expect(res.statusCode).toBe(500);
    await Sentry.flush(2_000);
    const [event] = sentry.events();
    expect(event).toBeDefined();
    expect(event).toMatchObject({
      release: 'v-test',
      environment: 'test',
      tags: { app: 'api', requestId: expect.any(String) },
      exception: {
        values: [
          expect.objectContaining({
            type: 'DrizzleQueryError',
            value: 'DrizzleQueryError insert into "webhook_events" values ($1)',
          }),
        ],
      },
    });
    // Source lines around each stack frame are code, not data (the probe's own source holds the
    // literal text): leave them out, then nothing from the request may remain.
    const raw = sentry.items
      .map((item) => item.raw)
      .join('\n')
      .replace(/"(pre_context|post_context)":\[[^\]]*\]/g, '')
      .replace(/"context_line":"(?:[^"\\]|\\.)*"/g, '');
    for (const secret of [
      'Private Customer Message',
      'Private Search',
      'eyJ-secret',
      'cookie-secret',
    ]) {
      expect(raw).not.toContain(secret);
    }
  });

  it('sends nothing for an expected 4xx', async () => {
    const before = sentry.events().length;
    await app.inject({ method: 'GET', url: '/v1/test/app-error' });
    await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
    await Sentry.flush(2_000);
    expect(sentry.events().length).toBe(before);
  });
});
