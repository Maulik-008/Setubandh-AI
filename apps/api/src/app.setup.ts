import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import type { AppEnv } from './core/env';
import { requestIdFor } from './core/request-id';
import { setupOpenApi } from './core/openapi';
import { ApiMetrics } from './core/metrics';

/** Routes that live outside /v1 (infrastructure probes, provider webhooks, Admin lite). */
export const UNVERSIONED_ROUTES = [
  'health/live',
  'health/ready',
  'webhooks/meta',
  'webhooks/meta/data-deletion',
  'admin/{*path}',
];

/** The API only answers JSON, so its pages may load nothing and be framed by no one (M1-33). */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * Headers every API response carries (M1-33; requirements §14.3; ASVS 8.1.1, 14.4). Swagger UI (/v1/docs, never in
 * production) is a real page, so it keeps the browser defaults for its scripts and styles. HSTS is
 * only sent in production, where the API is on HTTPS.
 */
export function securityHeaders(nodeEnv: AppEnv['NODE_ENV'], url: string): Record<string, string> {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'same-site',
    // Every answer is for one signed-in person (tokens, messages): no shared or browser caches.
    'cache-control': 'no-store',
  };
  if (!url.startsWith('/v1/docs')) headers['content-security-policy'] = API_CSP;
  if (nodeEnv === 'production')
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

/**
 * Nest application options shared by main.ts and API tests. `rawBody` keeps the exact request
 * bytes next to the parsed JSON, so webhook signatures are checked on what was signed (M1-15).
 */
export const APP_OPTIONS = { rawBody: true } as const;

/** The largest JSON body the API reads (files go straight to storage). */
const BODY_LIMIT = 1024 * 1024;
/**
 * Meta batches events, up to 3 MB in one WhatsApp delivery. A refused delivery is lost once Meta
 * stops retrying, so this route takes more than any other.
 */
const META_WEBHOOK_PATH = '/webhooks/meta';
const META_BODY_LIMIT = 4 * BODY_LIMIT;

/** The Fastify adapter used by main.ts and by API tests. */
export function createFastifyAdapter(): FastifyAdapter {
  return new FastifyAdapter({
    genReqId: requestIdFor,
    requestIdHeader: false,
    trustProxy: true,
    bodyLimit: BODY_LIMIT,
  });
}

/** App-level setup shared by main.ts and API tests, so tests exercise the real configuration. */
export async function configureApp(app: NestFastifyApplication, env: AppEnv): Promise<ApiMetrics> {
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      if (route.url === META_WEBHOOK_PATH) route.bodyLimit = META_BODY_LIMIT;
    });
  await app.register(fastifyCookie);
  // The web app (APP_URL) calls the API on its own host (requirements §4.4): allow exactly that
  // origin, with credentials so the httpOnly refresh cookie travels with /v1/auth/refresh.
  await app.register(fastifyCors, {
    // Admin lite (M1-30) is served on its own origin (ADMIN_URL) and calls /admin/*.
    origin: [new URL(env.APP_URL).origin, new URL(env.ADMIN_URL).origin],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'x-workspace-id', 'x-request-id'],
    exposedHeaders: ['x-request-id', 'retry-after'],
    maxAge: 600,
  });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('v1', { exclude: UNVERSIONED_ROUTES });
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, reply, done) => {
      void reply.header('x-request-id', request.id);
      void reply.headers(securityHeaders(env.NODE_ENV, request.url));
      done();
    });
  const metrics = new ApiMetrics();
  metrics.instrument(app.getHttpAdapter().getInstance());
  if (env.NODE_ENV !== 'production') setupOpenApi(app);
  return metrics;
}
