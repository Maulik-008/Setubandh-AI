import type { AddressInfo } from 'node:net';
import { metaSignature } from '@setubandh/channels';
import { adminQuery } from '@setubandh/testing';
import autocannon from 'autocannon';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-15 AC: p99 acknowledgement under 300 ms at 100 requests per second, locally. The real API
// listens on a port, with real Postgres and Valkey behind it (every request stores and enqueues).
const APP_SECRET = 'meta-app-secret-for-load';
const RATE = 100;
const SECONDS = 10;

describe('Meta webhook ingress under load', () => {
  let t: AuthTestApp;
  let url: string;

  beforeAll(async () => {
    t = await bootAuthApi({ env: { META_APP_SECRET: APP_SECRET } });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const address = t.app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${address.port}/webhooks/meta`;
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it(`AC: p99 under 300 ms at ${RATE} requests per second for ${SECONDS} seconds, zero errors`, async () => {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '102290129340398',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '15550783881',
                  phone_number_id: '106540352242922',
                },
                statuses: [
                  {
                    id: 'wamid.load',
                    status: 'delivered',
                    timestamp: '1765800000',
                    recipient_id: '919812345678',
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const result = await autocannon({
      url,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': metaSignature(body, APP_SECRET),
      },
      body,
      connections: 10,
      overallRate: RATE,
      duration: SECONDS,
    });
    const p99 = result.latency.p99;
    process.stdout.write(
      `webhook ingress: ${result.requests.total} requests, p50 ${result.latency.p50} ms, p99 ${p99} ms, max ${result.latency.max} ms\n`,
    );
    expect(result.errors).toBe(0);
    expect(result.timeouts).toBe(0);
    expect(result.non2xx).toBe(0);
    expect(result.requests.total).toBeGreaterThanOrEqual(RATE * SECONDS * 0.9);
    expect(p99).toBeLessThan(300);
    const [stored] = await adminQuery<{ n: number }>(
      t.db.adminUrl,
      'SELECT count(*)::int AS n FROM webhook_events',
    );
    // Every acknowledged request was stored (requests still in flight at the end count too).
    expect(stored!.n).toBeGreaterThanOrEqual(result['2xx']);
  }, 60_000);
});
