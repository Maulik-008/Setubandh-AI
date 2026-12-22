import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_CSP, securityHeaders } from '../src/app.setup';
import { bootApi } from './support/app';

// M1-33 (requirements §14.3): every API response tells the browser to sniff nothing, send no
// referrer, frame nothing and load nothing.
describe('API security headers', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await bootApi();
  });
  afterAll(async () => {
    await app.close();
  });

  it('are on a JSON response', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/live' });
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': API_CSP,
      'cross-origin-resource-policy': 'same-site',
      'cache-control': 'no-store',
    });
  });

  it('are on an error response too', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe(API_CSP);
  });

  it('leave Swagger UI its own page policy outside production', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/docs' });
    expect(res.headers['content-security-policy']).toBeUndefined();
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('add HSTS in production only', () => {
    expect(securityHeaders('production', '/v1/me')['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(securityHeaders('development', '/v1/me')['strict-transport-security']).toBeUndefined();
    expect(securityHeaders('test', '/v1/me')['strict-transport-security']).toBeUndefined();
  });
});
