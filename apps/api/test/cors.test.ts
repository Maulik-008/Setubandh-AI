import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { testEnv } from '@setubandh/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApi } from './support/app';

// M1-13: the web app on APP_URL calls the API on its own host, with the refresh cookie.
describe('CORS', () => {
  let app: NestFastifyApplication;
  const appOrigin = new URL(testEnv().APP_URL ?? '').origin;
  const adminOrigin = new URL(testEnv().ADMIN_URL ?? '').origin;
  beforeAll(async () => {
    app = await bootApi();
  });
  afterAll(async () => {
    await app.close();
  });

  it('allows the web app origin with credentials and the workspace header', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/members',
      headers: {
        origin: appOrigin,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization,x-workspace-id',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(appOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(String(res.headers['access-control-allow-headers'])).toContain('x-workspace-id');
  });

  it('gives no CORS grant to any other origin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { origin: 'https://evil.example' },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  // M1-33: the allowlist is exactly the two apps.
  it('allows a preflight from Admin lite for the admin routes', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/admin/tenants',
      headers: { origin: adminOrigin, 'access-control-request-method': 'POST' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(adminOrigin);
  });

  it('gives a preflight from any other origin no grant', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/members',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
