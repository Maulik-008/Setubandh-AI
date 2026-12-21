import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@setubandh/db';
import { adminQuery, createTestDatabase, testEnv, type TestDatabase } from '@setubandh/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { ENV } from '../src/core/env';
import { DataDeletionService } from '../src/modules/platform';

// M1-32: Meta data deletion (requirements §5.5, P10-02). Real Postgres, Valkey and S3: the person's
// Messenger and Instagram contacts go in every workspace, with their media; stored payloads that
// name them are scrubbed; WhatsApp contacts and other people stay.
describe('Meta data deletion job (M1-32)', () => {
  let app: INestApplicationContext;
  let service: DataDeletionService;
  let testDb: TestDatabase;
  let s3: S3Client;
  const bucket = () => inject('s3').bucket;
  const PSID = '7712345678901234';
  const OTHER = '7712345678909999';

  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(testDb.adminUrl, text, params);

  const tenantA = uuidv7();
  const tenantB = uuidv7();
  const member = uuidv7();
  const channels = {
    aMessenger: uuidv7(),
    aWhatsapp: uuidv7(),
    bInstagram: uuidv7(),
  };

  async function seedTenant(id: string, name: string) {
    await q(
      `INSERT INTO tenants (id, name, slug, status, country, currency, timezone)
       VALUES ($1, $2, $3, 'active', 'IN', 'INR', 'Asia/Kolkata')`,
      [id, name, `${name.toLowerCase()}-${id}`],
    );
  }
  async function seedChannel(tenantId: string, id: string, type: string, external: string) {
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, $3, $3, $4, '{}', 'x')`,
      [id, tenantId, type, external],
    );
    const route =
      type === 'messenger' ? 'fb_page' : type === 'instagram' ? 'ig_account' : 'wa_phone_number';
    await q(
      `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [uuidv7(), route, external, tenantId, id],
    );
  }

  /** A contact with one identity, a conversation, a message with stored media, a note and a notification. */
  async function seedPerson(tenantId: string, channelId: string, type: string, externalId: string) {
    const contact = uuidv7();
    const conversation = uuidv7();
    const message = uuidv7();
    const attachment = uuidv7();
    const key = `tenants/${tenantId}/attachments/${attachment}`;
    await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Arjun')`, [
      contact,
      tenantId,
    ]);
    await q(
      `INSERT INTO contact_identities (id, tenant_id, contact_id, channel_id, channel_type, external_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [uuidv7(), tenantId, contact, channelId, type, externalId],
    );
    await q(
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status) VALUES ($1, $2, $3, $4, 'open')`,
      [conversation, tenantId, channelId, contact],
    );
    await q(
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, external_id, sent_at)
       VALUES ($1, $2, $3, $4, 'in', 'contact', 'image', '{"type":"image"}', $5, now())`,
      [message, tenantId, conversation, channelId, `mid.${message}`],
    );
    await q(
      `INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
       SELECT tenant_id, channel_id, external_id, id, created_at FROM messages WHERE id = $1`,
      [message],
    );
    await q(
      `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, filename, status)
       SELECT $1, tenant_id, id, created_at, channel_id, 'image', 'image/png', 3, $2, 'a.png', 'ready' FROM messages WHERE id = $3`,
      [attachment, key, message],
    );
    await q(
      `INSERT INTO notes (id, tenant_id, conversation_id, author_membership_id, body) VALUES ($1, $2, $3, $4, 'call back')`,
      [uuidv7(), tenantId, conversation, member],
    );
    await q(
      `INSERT INTO notifications (id, tenant_id, membership_id, type, data) VALUES ($1, $2, $3, 'new_conversation', $4)`,
      [uuidv7(), tenantId, member, JSON.stringify({ conversationId: conversation })],
    );
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket(),
        Key: key,
        Body: Buffer.from('png'),
        ContentType: 'image/png',
      }),
    );
    return { contact, conversation, message, key };
  }

  async function objectExists(key: string): Promise<boolean> {
    try {
      await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
      return true;
    } catch {
      return false;
    }
  }
  const count = async (table: string, where: string, params: unknown[]) =>
    Number(
      (await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params))[0]!.n,
    );

  async function storeRequest(scopedId: string): Promise<string> {
    const id = uuidv7();
    await q(
      `INSERT INTO data_deletion_requests (id, confirmation_code, scoped_id, scoped_id_hash)
       VALUES ($1, $2, $3, 'hash')`,
      [id, `CODE${id.slice(-8).toUpperCase()}`, scopedId],
    );
    return id;
  }
  async function storeEvent(object: string, payload: object) {
    const id = uuidv7();
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload, processed_at)
       VALUES ($1, 'meta', $2, '{}', $3, now())`,
      [id, tenantA, JSON.stringify({ object, ...payload })],
    );
    return id;
  }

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
    const env = {
      ...testEnv(),
      NODE_ENV: 'test',
      REDIS_URL: `${inject('valkeyUrl')}/11`,
      DATABASE_URL: testDb.appUrl,
      S3_ENDPOINT: s3Info.endpoint,
      S3_BUCKET: s3Info.bucket,
      S3_ACCESS_KEY: s3Info.accessKey,
      S3_SECRET_KEY: s3Info.secretKey,
    };
    await seedTenant(tenantA, 'Kesari');
    await seedTenant(tenantB, 'Neel');
    await seedChannel(tenantA, channels.aMessenger, 'messenger', '106540352242001');
    await seedChannel(tenantA, channels.aWhatsapp, 'whatsapp', '109876543210001');
    await seedChannel(tenantB, channels.bInstagram, 'instagram', '17841400000000001');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();
    app = await moduleRef.init();
    service = app.get(DataDeletionService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    s3?.destroy();
    await testDb?.drop();
  });

  it('AC: deletes the person in every workspace, scrubs payloads, completes and forgets the ID', async () => {
    const a = await seedPerson(tenantA, channels.aMessenger, 'messenger', PSID);
    const b = await seedPerson(tenantB, channels.bInstagram, 'instagram', PSID);
    // A WhatsApp contact whose number happens to equal the ID, and another Messenger customer.
    const whatsapp = await seedPerson(tenantA, channels.aWhatsapp, 'whatsapp', PSID);
    const other = await seedPerson(tenantA, channels.aMessenger, 'messenger', OTHER);
    const named = await storeEvent('page', { entry: [{ messaging: [{ sender: { id: PSID } }] }] });
    const longer = await storeEvent('page', {
      entry: [{ messaging: [{ sender: { id: `${PSID}5` } }] }],
    });
    const wa = await storeEvent('whatsapp_business_account', { entry: [{ id: PSID }] });
    const requestId = await storeRequest(PSID);

    expect(await service.process(requestId)).toEqual({ status: 'completed', contactsDeleted: 2 });

    for (const gone of [a, b]) {
      expect(await count('contacts', 'id = $1', [gone.contact])).toBe(0);
      expect(await count('conversations', 'id = $1', [gone.conversation])).toBe(0);
      expect(await count('messages', 'id = $1', [gone.message])).toBe(0);
      expect(await count('attachments', 'message_id = $1', [gone.message])).toBe(0);
      expect(await count('message_external_ids', 'message_id = $1', [gone.message])).toBe(0);
      expect(await count('notes', 'conversation_id = $1', [gone.conversation])).toBe(0);
      expect(
        await count('notifications', `data->>'conversationId' = $1`, [gone.conversation]),
      ).toBe(0);
      expect(await objectExists(gone.key)).toBe(false);
    }
    for (const kept of [whatsapp, other]) {
      expect(await count('contacts', 'id = $1', [kept.contact])).toBe(1);
      expect(await count('messages', 'id = $1', [kept.message])).toBe(1);
      expect(
        await count('notifications', `data->>'conversationId' = $1`, [kept.conversation]),
      ).toBe(1);
      expect(await objectExists(kept.key)).toBe(true);
    }

    const events = await q<{ id: string; payload: unknown; error: string | null }>(
      'SELECT id, payload, error FROM webhook_events',
    );
    const byId = Object.fromEntries(events.map((e) => [e.id, e]));
    expect(byId[named]).toMatchObject({ payload: { scrubbed: true }, error: 'scrubbed' });
    expect(byId[longer]!.error).toBeNull();
    expect(byId[wa]!.error).toBeNull();

    const [request] = await q<{
      status: string;
      scoped_id: string | null;
      contacts_deleted: number;
    }>('SELECT status, scoped_id, contacts_deleted FROM data_deletion_requests WHERE id = $1', [
      requestId,
    ]);
    expect(request).toEqual({ status: 'completed', scoped_id: null, contacts_deleted: 2 });

    const audits = await q<{ tenant_id: string; actor_type: string; metadata: object }>(
      `SELECT tenant_id, actor_type, metadata FROM audit_logs WHERE action = 'contact.deleted_by_request'`,
    );
    expect(audits.map((x) => x.tenant_id).sort()).toEqual([tenantA, tenantB].sort());
    expect(JSON.stringify(audits)).not.toContain(PSID);

    // Idempotent: a repeated job finds the request completed and does nothing.
    expect(await service.process(requestId)).toEqual({ status: 'skipped', contactsDeleted: 0 });
  });

  it('completes with 0 when nobody matches (a Facebook Login user)', async () => {
    const requestId = await storeRequest('1000000000000001');
    expect(await service.process(requestId)).toEqual({ status: 'completed', contactsDeleted: 0 });
  });
});
