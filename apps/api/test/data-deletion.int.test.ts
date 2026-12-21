import { Writable } from 'node:stream';
import { signRequest } from '@setubandh/channels';
import { adminQuery } from '@setubandh/testing';
import { DATA_DELETION_JOB } from '@setubandh/shared';
import { ENV, type AppEnv } from '../src/core/env';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { describeRouteAccess } from '../src/core/access';
import { LOG_DESTINATION } from '../src/core/logging';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-32: Meta's data deletion callback and the public status (requirements §5.5, P10-02).
const APP_SECRET = 'meta-app-secret-for-tests';
const SCOPED_ID = '7712345678901234';

describe('Meta data deletion callback (M1-32)', () => {
  let t: AuthTestApp;
  let jobs: Queue;
  const logs: string[] = [];
  const capture = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });

  const post = (body: string, contentType = 'application/x-www-form-urlencoded') =>
    t.app.inject({
      method: 'POST',
      url: '/webhooks/meta/data-deletion',
      payload: body,
      headers: { 'content-type': contentType },
    });
  const signed = (userId = SCOPED_ID, secret = APP_SECRET) =>
    `signed_request=${encodeURIComponent(
      signRequest({ algorithm: 'HMAC-SHA256', issued_at: 1_766_300_000, user_id: userId }, secret),
    )}`;
  const rows = () =>
    adminQuery<{
      id: string;
      confirmation_code: string;
      scoped_id: string | null;
      scoped_id_hash: string;
      status: string;
    }>(t.db.adminUrl, 'SELECT * FROM data_deletion_requests ORDER BY created_at');

  beforeAll(async () => {
    t = await bootAuthApi({
      env: { META_APP_SECRET: APP_SECRET },
      override: (b) => b.overrideProvider(LOG_DESTINATION).useValue(capture),
    });
    jobs = new Queue('platform', { connection: { url: inject('valkeyUrl') } });
  }, 120_000);

  afterAll(async () => {
    await jobs?.close();
    await t?.close();
  });

  beforeEach(async () => {
    await adminQuery(t.db.adminUrl, 'DELETE FROM data_deletion_requests');
  });

  it('stores a signed request, queues the deletion and answers the status link and code', async () => {
    const res = await post(signed());
    expect(res.statusCode).toBe(200);
    const body = res.json<{ url: string; confirmation_code: string }>();
    expect(body.confirmation_code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
    expect(body.url).toBe(
      `${new URL(t.app.get<AppEnv>(ENV).APP_URL).origin}/data-deletion?code=${body.confirmation_code}`,
    );

    const [row] = await rows();
    expect(row).toMatchObject({
      confirmation_code: body.confirmation_code,
      scoped_id: SCOPED_ID,
      status: 'pending',
    });
    expect(row!.scoped_id_hash).toMatch(/^[0-9a-f]{64}$/);
    const job = await jobs.getJob(`deletion-${row!.id}`);
    expect(job?.name).toBe(DATA_DELETION_JOB);
    expect(job?.data).toEqual({ requestId: row!.id });
  });

  it('answers the same code while the request is pending', async () => {
    const first = (await post(signed())).json<{ confirmation_code: string }>();
    const second = (await post(signed())).json<{ confirmation_code: string }>();
    expect(second.confirmation_code).toBe(first.confirmation_code);
    expect(await rows()).toHaveLength(1);
    const other = (await post(signed('5550001112223'))).json<{ confirmation_code: string }>();
    expect(other.confirmation_code).not.toBe(first.confirmation_code);
  });

  it('refuses a missing, forged or malformed request with 422 and stores nothing', async () => {
    for (const body of [
      '',
      'signed_request=',
      'signed_request=abc.def',
      signed(SCOPED_ID, 'another-secret'),
    ]) {
      const res = await post(body);
      expect(res.statusCode, body).toBe(422);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_FAILED');
    }
    expect(await rows()).toHaveLength(0);
  });

  it('accepts the same field as JSON', async () => {
    const value = decodeURIComponent(signed().slice('signed_request='.length));
    const res = await post(JSON.stringify({ signed_request: value }), 'application/json');
    expect(res.statusCode).toBe(200);
  });

  it('shows the status by code, in any case, and 404 for an unknown code', async () => {
    const { confirmation_code: code } = (await post(signed())).json<{
      confirmation_code: string;
    }>();
    const res = await t.app.inject({
      method: 'GET',
      url: `/v1/data-deletion/${code.toLowerCase()}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      confirmationCode: code,
      status: 'pending',
      requestedAt: expect.any(String),
      completedAt: null,
    });

    await adminQuery(
      t.db.adminUrl,
      `UPDATE data_deletion_requests SET status = 'completed', completed_at = now(), scoped_id = NULL`,
    );
    const done = await t.app.inject({ method: 'GET', url: `/v1/data-deletion/${code}` });
    expect(done.json<{ status: string; completedAt: string }>()).toMatchObject({
      status: 'completed',
      completedAt: expect.any(String),
    });

    for (const unknown of ['ABCDEFGHJKLM', 'nope']) {
      const missing = await t.app.inject({ method: 'GET', url: `/v1/data-deletion/${unknown}` });
      expect(missing.statusCode).toBe(404);
    }
  });

  it('never logs the ID or the signed request', async () => {
    logs.length = 0;
    const body = signed();
    await post(body);
    const all = logs.join('\n');
    expect(all).toContain('Data deletion request stored');
    expect(all).not.toContain(SCOPED_ID);
    expect(all).not.toContain(decodeURIComponent(body.slice('signed_request='.length)));
  });

  it('declares both routes @Public; the callback outside /v1', () => {
    const routes = describeRouteAccess(t.app)
      .filter((r) => r.path.includes('data-deletion'))
      .map((r) => `${r.method} ${r.path} ${r.access}`)
      .sort();
    expect(routes).toEqual([
      'GET /v1/data-deletion/:code public',
      'POST /webhooks/meta/data-deletion public',
    ]);
  });
});
