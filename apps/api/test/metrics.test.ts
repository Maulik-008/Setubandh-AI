import type { Server } from 'node:http';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMetricsServer } from '../src/core/metrics';
import { bootApi, metricsOf } from './support/app';

// M1-34: request latency is measured, served on an internal port, and never on the public one.
describe('API metrics', () => {
  let app: NestFastifyApplication;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    app = await bootApi();
    server = await startMetricsServer(metricsOf(app).registry, 0);
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {
    server.close();
    await app.close();
  });

  it('times requests by route template and status class, never by raw URL', async () => {
    await app.inject({ method: 'GET', url: '/health/live' });
    await app.inject({ method: 'GET', url: '/v1/does-not-exist?secret=abc' });
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    expect(body).toMatch(
      /http_request_duration_seconds_count\{app="api",method="GET",route="\/health\/live",status_class="2xx"\} 1/,
    );
    expect(body).toMatch(/route="unmatched",status_class="4xx"/);
    expect(body).not.toContain('does-not-exist');
    expect(body).not.toContain('secret');
    // Node process metrics come with it.
    expect(body).toContain('process_cpu_seconds_total');
    expect(body).toContain('nodejs_eventloop_lag_seconds');
  });

  it('answers only GET /metrics on the internal port', async () => {
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/metrics`, { method: 'POST' })).status).toBe(404);
  });

  it('is not served on the public port', async () => {
    for (const url of ['/metrics', '/v1/metrics']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('http_request_duration_seconds');
    }
  });
});
