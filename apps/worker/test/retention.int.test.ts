import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@setubandh/db';
import { RETENTION_TENANT_JOB } from '@setubandh/shared';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import type { Queue } from 'bullmq';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { RETENTION_BATCH, RetentionService } from '../src/modules/platform';

// M1-32 (plan §6.2, P10-03): messages older than the workspace's history go, with their media and
// dedup keys, in batches; newer messages and other workspaces stay. Real Postgres and S3.
describe('message history retention (M1-32)', () => {
  let app: INestApplicationContext;
  let service: RetentionService;
  let testDb: TestDatabase;
  let s3: S3Client;
  const NOW = new Date('2026-12-21T01:47:00Z');
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);

  async function seedWorkspace() {
    const tenant = uuidv7();
    const channel = uuidv7();
    const contact = uuidv7();
    const conversation = uuidv7();
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, 'Shop', $2, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [tenant, `shop-${tenant}`],
    );
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'whatsapp', 'WA', $3, '{}', 'x')`,
      [channel, tenant, `wa-${channel}`],
    );
    await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Riya')`, [
      contact,
      tenant,
    ]);
    await q(
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status, last_activity_at, last_message_preview)
       VALUES ($1, $2, $3, $4, 'open', $5, 'old preview')`,
      [conversation, tenant, channel, contact, new Date('2025-06-01T00:00:00Z')],
    );
    return { tenant, channel, conversation };
  }

  /** A message at `at`, with a dedup key and stored media. */
  async function seedMessage(
    ws: { tenant: string; channel: string; conversation: string },
    at: Date,
  ) {
    const id = uuidv7();
    const key = `tenants/${ws.tenant}/attachments/${uuidv7()}`;
    await q(
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, external_id, sent_at, created_at)
       VALUES ($1, $2, $3, $4, 'in', 'contact', 'image', '{"type":"image"}', $5, $6, $6)`,
      [id, ws.tenant, ws.conversation, ws.channel, `wamid.${id}`, at],
    );
    await q(
      `INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [ws.tenant, ws.channel, `wamid.${id}`, id, at],
    );
    await q(
      `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, filename, status)
       VALUES ($1, $2, $3, $4, $5, 'image', 'image/png', 3, $6, 'a.png', 'ready')`,
      [uuidv7(), ws.tenant, id, at, ws.channel, key],
    );
    await s3.send(
      new PutObjectCommand({ Bucket: inject('s3').bucket, Key: key, Body: Buffer.from('png') }),
    );
    return { id, key };
  }

  async function exists(key: string) {
    try {
      await s3.send(new GetObjectCommand({ Bucket: inject('s3').bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }
  const count = async (table: string, tenant: string) =>
    Number(
      (
        await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [tenant])
      )[0]!.n,
    );

  beforeAll(async () => {
    testDb = await createTestDatabase(inject('postgresUrl'));
    await migrate({ adminUrl: testDb.adminUrl, appUrl: testDb.appUrl });
    const s3Info = inject('s3');
    s3 = new S3Client({
      endpoint: s3Info.endpoint,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: s3Info.accessKey, secretAccessKey: s3Info.secretKey },
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue({
        ...testEnv(),
        NODE_ENV: 'test',
        REDIS_URL: `${inject('valkeyUrl')}/12`,
        DATABASE_URL: testDb.appUrl,
        S3_ENDPOINT: s3Info.endpoint,
        S3_BUCKET: s3Info.bucket,
        S3_ACCESS_KEY: s3Info.accessKey,
        S3_SECRET_KEY: s3Info.secretKey,
      })
      .compile();
    app = await moduleRef.init();
    service = app.get(RetentionService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    s3?.destroy();
    await testDb?.drop();
  });

  it('AC: deletes messages past the beta plan’s 12 months with their media; keeps newer ones', async () => {
    const ws = await seedWorkspace();
    const old = await seedMessage(ws, new Date('2025-11-30T00:00:00Z'));
    const recent = await seedMessage(ws, new Date('2026-01-15T00:00:00Z'));
    const other = await seedWorkspace();
    const otherOld = await seedMessage(other, new Date('2025-11-30T00:00:00Z'));

    const result = await service.run(ws.tenant, NOW);
    expect(result).toEqual({
      months: 12,
      cutoff: '2025-12-21T01:47:00.000Z',
      attachments: 1,
      externalIds: 1,
      messages: 1,
      previewsCleared: 1,
    });
    expect(await count('messages', ws.tenant)).toBe(1);
    expect(await count('attachments', ws.tenant)).toBe(1);
    expect(await count('message_external_ids', ws.tenant)).toBe(1);
    expect(await exists(old.key)).toBe(false);
    expect(await exists(recent.key)).toBe(true);
    const [conv] = await q<{ last_message_preview: string | null }>(
      'SELECT last_message_preview FROM conversations WHERE id = $1',
      [ws.conversation],
    );
    expect(conv!.last_message_preview).toBeNull();
    // The other workspace is untouched until its own job runs.
    expect(await count('messages', other.tenant)).toBe(1);
    expect(await exists(otherOld.key)).toBe(true);

    // Idempotent: a rerun finds nothing.
    expect(await service.run(ws.tenant, NOW)).toMatchObject({
      attachments: 0,
      externalIds: 0,
      messages: 0,
      previewsCleared: 0,
    });
  });

  it('uses an active override, treats 0 as 1 month, and ignores an expired override', async () => {
    const ws = await seedWorkspace();
    await seedMessage(ws, new Date('2026-10-01T00:00:00Z'));
    await q(
      `INSERT INTO entitlement_overrides (tenant_id, key, value, reason) VALUES ($1, 'historyMonths', 3, 'pilot')`,
      [ws.tenant],
    );
    expect(await service.historyMonths(ws.tenant)).toBe(3);
    expect((await service.run(ws.tenant, NOW))!.messages).toBe(0);

    await q(`UPDATE entitlement_overrides SET value = 0 WHERE tenant_id = $1`, [ws.tenant]);
    expect(await service.historyMonths(ws.tenant)).toBe(1);
    expect((await service.run(ws.tenant, NOW))!.messages).toBe(1);

    await q(
      `UPDATE entitlement_overrides SET value = 1, expires_at = now() - interval '1 day' WHERE tenant_id = $1`,
      [ws.tenant],
    );
    expect(await service.historyMonths(ws.tenant)).toBe(12);
    expect(await service.historyMonths(uuidv7())).toBeNull();
  });

  it('deletes in batches past the batch size', async () => {
    const ws = await seedWorkspace();
    await q(
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
       SELECT uuidv7(), $1, $2, $3, 'in', 'contact', 'text', '{"type":"text","text":"x"}', ts, ts
       FROM generate_series(1, $4::int) AS g, LATERAL (SELECT timestamptz '2025-01-01' + g * interval '1 minute' AS ts) t`,
      [ws.tenant, ws.conversation, ws.channel, RETENTION_BATCH + 7],
    );
    expect((await service.run(ws.tenant, NOW))!.messages).toBe(RETENTION_BATCH + 7);
    expect(await count('messages', ws.tenant)).toBe(0);
  });

  it('queues one job per workspace per day', async () => {
    const queue = (service as unknown as { queue: Queue }).queue;
    const add = vi.spyOn(queue, 'add').mockResolvedValue({} as never);
    const queued = await service.fanOut(NOW);
    expect(queued).toBeGreaterThanOrEqual(3);
    expect(add).toHaveBeenCalledTimes(queued);
    const [name, data, opts] = add.mock.calls[0]!;
    expect(name).toBe(RETENTION_TENANT_JOB);
    expect(opts?.jobId).toBe(`retention-${(data as { tenantId: string }).tenantId}-2026-12-21`);
    add.mockRestore();
  });
});
