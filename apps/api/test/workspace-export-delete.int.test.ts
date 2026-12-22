import { randomUUID } from 'node:crypto';
import { createDatabase, type Database } from '@setubandh/db';
import { adminQuery } from '@setubandh/testing';
import { strFromU8, unzipSync } from 'fflate';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENV, type AppEnv } from '../src/core/env';
import { StorageService } from '../src/modules/files';
import { deleteWorkspace, exportWorkspace, toCsv } from '../src/modules/platform-admin';
import { createTestAdmin, type TestAdmin } from './support/admin';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-32 (plan P10-01): the workspace export and deletion scripts, on real Postgres and S3.
const PASSWORD = 'correct horse battery staple';
const CUSTOMER_TEXT = 'Is the "blue, long" kurta in stock?\nSize M';

describe('workspace export and deletion scripts (M1-32)', () => {
  let t: AuthTestApp;
  let appDb: Database;
  let adminDb: Database;
  let storage: StorageService;
  let admin: TestAdmin;
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);

  /** A workspace from a real signup, with a row in the inbox tables and a stored file. */
  async function workspace(name: string) {
    const email = `owner-${randomUUID()}@example.com`;
    await t.app.inject({
      method: 'POST',
      url: '/v1/auth/signup',
      payload: {
        name: 'Owner',
        email,
        password: PASSWORD,
        workspaceName: name,
        acceptedTerms: true,
      },
    });
    const [tenant] = await q<{ id: string; slug: string }>(
      `SELECT t.id, t.slug FROM tenants t JOIN memberships m ON m.tenant_id = t.id
       JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
      [email],
    );
    const id = tenant!.id;
    const [membership] = await q<{ id: string }>(
      'SELECT id FROM memberships WHERE tenant_id = $1',
      [id],
    );
    const channel = uuidv7();
    const contact = uuidv7();
    const conversation = uuidv7();
    const message = uuidv7();
    const key = `tenants/${id}/attachments/${uuidv7()}`;
    await q(
      `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
       VALUES ($1, $2, 'messenger', 'Page', $3, '{}', 'sealed')`,
      [channel, id, `page-${channel}`],
    );
    await q(
      `INSERT INTO channel_routes (id, external_type, external_id, tenant_id, channel_id)
       VALUES ($1, 'fb_page', $2, $3, $4)`,
      [uuidv7(), `page-${channel}`, id, channel],
    );
    await q(`INSERT INTO contacts (id, tenant_id, name) VALUES ($1, $2, 'Riya')`, [contact, id]);
    await q(
      `INSERT INTO contact_identities (id, tenant_id, contact_id, channel_id, channel_type, external_id)
       VALUES ($1, $2, $3, $4, 'messenger', $5)`,
      [uuidv7(), id, contact, channel, `psid-${contact}`],
    );
    await q(
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, status) VALUES ($1, $2, $3, $4, 'open')`,
      [conversation, id, channel, contact],
    );
    await q(
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, external_id, sent_at)
       VALUES ($1, $2, $3, $4, 'in', 'contact', 'text', $5, $6, now())`,
      [
        message,
        id,
        conversation,
        channel,
        JSON.stringify({ type: 'text', text: CUSTOMER_TEXT }),
        `mid.${message}`,
      ],
    );
    await q(
      `INSERT INTO message_external_ids (tenant_id, channel_id, external_id, message_id, message_created_at)
       SELECT tenant_id, channel_id, external_id, id, created_at FROM messages WHERE id = $1`,
      [message],
    );
    await q(
      `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, filename, status)
       SELECT $1, tenant_id, id, created_at, channel_id, 'image', 'image/png', 3, $2, 'photo.png', 'ready' FROM messages WHERE id = $3`,
      [uuidv7(), key, message],
    );
    await q(
      `INSERT INTO notes (id, tenant_id, conversation_id, author_membership_id, body) VALUES ($1, $2, $3, $4, 'VIP')`,
      [uuidv7(), id, conversation, membership!.id],
    );
    await q(
      `INSERT INTO notifications (id, tenant_id, membership_id, type, data) VALUES ($1, $2, $3, 'new_conversation', $4)`,
      [uuidv7(), id, membership!.id, JSON.stringify({ conversationId: conversation })],
    );
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload, processed_at)
       VALUES ($1, 'meta', $2, '{}', '{"object":"page"}', now())`,
      [uuidv7(), id],
    );
    await q(
      `INSERT INTO audit_logs (id, tenant_id, actor_type, action) VALUES ($1, $2, 'system', 'test.seed')`,
      [uuidv7(), id],
    );
    const { PutObjectCommand, S3Client } = await import('@aws-sdk/client-s3');
    const env = t.app.get<AppEnv>(ENV);
    const s3 = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    });
    await s3.send(
      new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: Buffer.from('png') }),
    );
    s3.destroy();
    return { id, slug: tenant!.slug, name, key, email };
  }

  /** Rows that still name the workspace, in every table with a tenant_id column. */
  async function rowsLeft(tenantId: string): Promise<Record<string, number>> {
    // Parent tables only: a partition's rows are counted through its parent.
    const tables = await q<{ table_name: string }>(
      `SELECT c.relname AS table_name FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition`,
    );
    const left: Record<string, number> = {};
    for (const { table_name } of tables) {
      const [row] = await q<{ n: string }>(
        `SELECT count(*) AS n FROM "${table_name}" WHERE tenant_id = $1`,
        [tenantId],
      );
      if (Number(row!.n) > 0) left[table_name] = Number(row!.n);
    }
    return left;
  }

  beforeAll(async () => {
    t = await bootAuthApi();
    appDb = createDatabase(t.db.appUrl, { max: 2 });
    adminDb = createDatabase(t.db.adminUrl, { max: 2 });
    storage = t.app.get(StorageService);
    admin = await createTestAdmin(t);
  }, 120_000);

  afterAll(async () => {
    await appDb?.close();
    await adminDb?.close();
    await t?.close();
  });

  it('writes CSV cells per RFC 4180', () => {
    expect(toCsv(['a', 'b', 'c', 'd'], [{ a: 'x,y', b: 'say "hi"', c: { k: 1 }, d: null }])).toBe(
      'a,b,c,d\r\n"x,y","say ""hi""","{""k"":1}",\r\n',
    );
  });

  it('AC: exports one workspace as CSV and JSON with a manifest, and audits it', async () => {
    const ws = await workspace('Export Shop');
    const other = await workspace('Other Shop');
    const now = new Date('2026-12-21T09:30:00Z');
    const result = await exportWorkspace(
      appDb,
      { tenantId: ws.id, adminEmail: admin.email, reason: 'Owner asked for an export' },
      now,
    );
    expect(result.filename).toBe(`export-${ws.slug}-2026-12-21.zip`);
    expect(result.counts).toEqual({
      contacts: 1,
      contact_identities: 1,
      conversations: 1,
      messages: 1,
      notes: 1,
      attachments: 1,
    });

    const files = unzipSync(result.zip);
    expect(Object.keys(files).sort()).toEqual(
      [
        'manifest.json',
        ...[
          'contacts',
          'contact_identities',
          'conversations',
          'messages',
          'notes',
          'attachments',
        ].flatMap((n) => [`${n}.csv`, `${n}.json`]),
      ].sort(),
    );
    const manifest = JSON.parse(strFromU8(files['manifest.json']!)) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      workspaceId: ws.id,
      workspaceName: 'Export Shop',
      legalVersion: '2026-12-21',
      exportedAt: now.toISOString(),
    });
    const messages = JSON.parse(strFromU8(files['messages.json']!)) as {
      content: { text: string };
    }[];
    expect(messages[0]!.content.text).toBe(CUSTOMER_TEXT);
    const csv = strFromU8(files['messages.csv']!);
    expect(csv.split('\r\n')[0]).toContain('conversationId');
    expect(csv).toContain('""text"":""Is the \\""blue, long\\"" kurta');
    // Only this workspace, and no storage internals.
    const everything = Object.values(files)
      .map((f) => strFromU8(f))
      .join('\n');
    expect(everything).not.toContain(other.id);
    expect(everything).not.toContain(ws.key);
    expect(strFromU8(files['attachments.json']!)).toContain('photo.png');

    const [audit] = await q<{ admin_id: string; tenant_id: string; reason: string }>(
      `SELECT admin_id, tenant_id, reason FROM platform_audit_logs WHERE action = 'tenant.export'`,
    );
    expect(audit).toEqual({
      admin_id: admin.id,
      tenant_id: ws.id,
      reason: 'Owner asked for an export',
    });
  });

  it('AC: deletes a workspace: no rows anywhere and no stored files, the other workspace intact', async () => {
    const ws = await workspace('Delete Shop');
    const other = await workspace('Keep Shop');
    expect(Object.keys(await rowsLeft(ws.id)).length).toBeGreaterThan(5);

    const result = await deleteWorkspace(adminDb, storage, {
      tenantId: ws.id,
      confirm: ws.slug,
      adminEmail: admin.email,
      reason: 'Owner closed the account',
    });
    expect(result).toEqual({ name: 'Delete Shop', objectsDeleted: 1 });

    // Only the platform audit log keeps the workspace id, by design.
    expect(await rowsLeft(ws.id)).toEqual({ platform_audit_logs: 1 });
    await expect(storage.head(ws.id, ws.key)).resolves.toBeNull();
    const [user] = await q<{ n: string }>('SELECT count(*) AS n FROM users WHERE email = $1', [
      ws.email,
    ]);
    expect(Number(user!.n)).toBe(1); // accounts stay; their membership is gone

    const kept = await rowsLeft(other.id);
    expect(kept).toMatchObject({ contacts: 1, conversations: 1, messages: 1, notes: 1 });
    expect(await storage.head(other.id, other.key)).not.toBeNull();

    const [audit] = await q<{ action: string; target_id: string; before: object; reason: string }>(
      `SELECT action, target_id, before, reason FROM platform_audit_logs WHERE action = 'tenant.delete'`,
    );
    expect(audit).toEqual({
      action: 'tenant.delete',
      target_id: ws.id,
      before: { name: 'Delete Shop', slug: ws.slug },
      reason: 'Owner closed the account',
    });
  });

  it('refuses a wrong confirmation, an unknown admin or workspace, and a missing reason', async () => {
    const ws = await workspace('Careful Shop');
    const base = { tenantId: ws.id, confirm: ws.slug, adminEmail: admin.email, reason: 'Asked' };
    await expect(
      deleteWorkspace(adminDb, storage, { ...base, confirm: 'careful' }),
    ).rejects.toThrow(`Pass --confirm ${ws.slug}`);
    await expect(
      deleteWorkspace(adminDb, storage, { ...base, adminEmail: 'nobody@example.com' }),
    ).rejects.toThrow('No active platform admin');
    await expect(
      deleteWorkspace(adminDb, storage, { ...base, tenantId: uuidv7() }),
    ).rejects.toThrow('No workspace has the id');
    await expect(deleteWorkspace(adminDb, storage, { ...base, reason: ' ' })).rejects.toThrow(
      '--reason',
    );
    await expect(
      exportWorkspace(appDb, { tenantId: 'not-a-uuid', adminEmail: admin.email, reason: 'x' }),
    ).rejects.toThrow('No workspace has the id');
    expect(await rowsLeft(ws.id)).toMatchObject({ contacts: 1 });
  });
});
