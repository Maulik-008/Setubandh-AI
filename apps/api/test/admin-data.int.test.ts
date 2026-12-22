import { randomUUID } from 'node:crypto';
import {
  adminAuditListSchema,
  adminChannelHealthSchema,
  adminTenantDetailSchema,
  adminTenantListSchema,
  adminWebhookDetailSchema,
  adminWebhookListSchema,
  META_QUEUE,
  type MessageSendJob,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { uuidv7 } from 'uuidv7';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { OUTBOUND_QUEUE_TOKEN, type OutboundQueue } from '../src/modules/inbox';
import {
  ADMIN_REPLAY_QUEUE,
  BullAdminReplayQueue,
  type AdminReplayQueue,
} from '../src/modules/platform-admin';
import { adminLogin, createTestAdmin } from './support/admin';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedChannel, seedConversation } from './support/inbox';

// M1-30: tenants, suspension, notes, webhook events and replay, channel health, the audit log.
const PASSWORD = 'correct horse battery staple';

class CapturingOutbound implements OutboundQueue {
  readonly jobs: MessageSendJob[] = [];
  enqueue(job: MessageSendJob): Promise<void> {
    this.jobs.push(job);
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

class CapturingReplay implements AdminReplayQueue {
  readonly batches: string[][] = [];
  replay(ids: readonly string[]): Promise<void> {
    this.batches.push([...ids]);
    return Promise.resolve();
  }
}

interface Workspace {
  id: string;
  owner: string;
  email: string;
}

describe('admin lite (M1-30)', () => {
  let t: AuthTestApp;
  const outbound = new CapturingOutbound();
  const replays = new CapturingReplay();
  let superToken: string;
  let supportToken: string;
  let financeToken: string;
  let superId: string;
  let a: Workspace;
  let b: Workspace;
  let channelA: string;

  const ip = () => `10.93.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    token: string | null,
    options: { payload?: object; workspaceId?: string; key?: string } = {},
  ) =>
    t.app.inject({
      method,
      url,
      payload: options.payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.workspaceId ? { 'x-workspace-id': options.workspaceId } : {}),
        ...(options.key ? { 'idempotency-key': options.key } : {}),
      },
    });
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { payload: { email, password: PASSWORD } })).json<{
      accessToken: string;
    }>().accessToken;
  const signup = async (workspaceName: string): Promise<Workspace> => {
    const email = `owner-${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      payload: { name: 'Owner', email, password: PASSWORD, workspaceName, acceptedTerms: true },
    });
    await call('POST', '/v1/auth/verify-email', null, {
      payload: { token: t.outbox.tokenFor(email) },
    });
    const owner = await login(email);
    const id = (await call('GET', '/v1/workspaces', owner)).json<{ workspaces: { id: string }[] }>()
      .workspaces[0]!.id;
    return { id, owner, email };
  };
  const send = (ws: Workspace, conversationId: string, payload: object) =>
    call('POST', `/v1/conversations/${conversationId}/messages`, ws.owner, {
      workspaceId: ws.id,
      payload,
      key: randomUUID(),
    });
  const storeEvent = async (tenantId: string | null, assets: Record<string, string[]>) => {
    const id = uuidv7();
    await q(
      `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload, processed_at)
       VALUES ($1, 'meta', $2, $3, $4, now())`,
      [
        id,
        tenantId,
        JSON.stringify(assets),
        JSON.stringify({ object: 'whatsapp_business_account' }),
      ],
    );
    return id;
  };

  beforeAll(async () => {
    t = await bootAuthApi({
      override: (builder) =>
        builder
          .overrideProvider(OUTBOUND_QUEUE_TOKEN)
          .useValue(outbound)
          .overrideProvider(ADMIN_REPLAY_QUEUE)
          .useValue(replays),
    });
    const superAdmin = await createTestAdmin(t, 'super_admin');
    superId = superAdmin.id;
    superToken = (await adminLogin(t, superAdmin)).token;
    supportToken = (await adminLogin(t, await createTestAdmin(t, 'support'))).token;
    financeToken = (await adminLogin(t, await createTestAdmin(t, 'finance'))).token;

    a = await signup(`Alpha ${randomUUID().slice(0, 6)}`);
    b = await signup(`Beta ${randomUUID().slice(0, 6)}`);
    channelA = await seedChannel(t.db.adminUrl, a.id, 'Alpha WhatsApp');
    await seedConversation(t.db.adminUrl, a.id, { channelId: channelA, texts: ['One', 'Two'] });
    await seedConversation(t.db.adminUrl, a.id, { channelId: channelA, texts: ['Three'] });
    await q(`UPDATE tenants SET assign_on_reply = false WHERE id = $1`, [a.id]);
  }, 180_000);

  afterAll(async () => {
    await t?.close();
  });

  describe('tenants', () => {
    it('AC: lists each workspace with its own counts, read per tenant', async () => {
      const res = await call('GET', '/admin/tenants', superToken);
      expect(res.statusCode, res.body).toBe(200);
      const list = adminTenantListSchema.parse(res.json());
      const rowA = list.items.find((r) => r.id === a.id);
      const rowB = list.items.find((r) => r.id === b.id);
      expect(rowA).toMatchObject({
        ownerEmail: a.email,
        members: 1,
        channels: 1,
        messagesLast7Days: 3,
        lastActiveAt: expect.any(String),
      });
      expect(rowB).toMatchObject({
        ownerEmail: b.email,
        members: 1,
        channels: 0,
        messagesLast7Days: 0,
        lastActiveAt: null,
      });
      // Newest first: Beta was created after Alpha.
      expect(list.items.findIndex((r) => r.id === b.id)).toBeLessThan(
        list.items.findIndex((r) => r.id === a.id),
      );
    });

    it('searches by name or owner email and filters by status', async () => {
      const byName = adminTenantListSchema.parse(
        (await call('GET', `/admin/tenants?q=${encodeURIComponent('alpha')}`, superToken)).json(),
      );
      expect(byName.items.map((r) => r.id)).toContain(a.id);
      expect(byName.items.map((r) => r.id)).not.toContain(b.id);
      const byEmail = adminTenantListSchema.parse(
        (await call('GET', `/admin/tenants?q=${encodeURIComponent(b.email)}`, superToken)).json(),
      );
      expect(byEmail.items.map((r) => r.id)).toEqual([b.id]);
      // A literal % matches nothing rather than everything.
      const wild = adminTenantListSchema.parse(
        (await call('GET', `/admin/tenants?q=${encodeURIComponent('%')}`, superToken)).json(),
      );
      expect(wild.items).toEqual([]);
      const suspended = await call('GET', '/admin/tenants?status=suspended', superToken);
      expect(adminTenantListSchema.parse(suspended.json()).items.map((r) => r.id)).not.toContain(
        a.id,
      );
      expect((await call('GET', '/admin/tenants?cursor=nope', superToken)).statusCode).toBe(422);
    });

    it('shows the detail: members, channels with health and the note', async () => {
      const res = await call('GET', `/admin/tenants/${a.id}`, superToken);
      expect(res.statusCode, res.body).toBe(200);
      const detail = adminTenantDetailSchema.parse(res.json());
      expect(detail).toMatchObject({ id: a.id, internalNote: null });
      expect(detail.members).toEqual([
        expect.objectContaining({ email: a.email, role: 'owner', status: 'active' }),
      ]);
      expect(detail.channels.map((c) => c.id)).toEqual([channelA]);
      expect((await call('GET', `/admin/tenants/${uuidv7()}`, superToken)).statusCode).toBe(404);
    });
  });

  describe('AC: suspending a workspace blocks sending at once; inbound and sign-in continue', () => {
    it('blocks send, template send and retry with 403, then unsuspend restores sending', async () => {
      const { conversationId } = await seedConversation(t.db.adminUrl, a.id, {
        channelId: channelA,
      });
      const before = (await call('GET', '/v1/workspace', a.owner, { workspaceId: a.id })).json<{
        status: string;
      }>().status;

      const suspended = await call('POST', `/admin/tenants/${a.id}/suspend`, superToken, {
        payload: { reason: 'Chargeback under review' },
      });
      expect(suspended.statusCode, suspended.body).toBe(200);
      expect(adminTenantDetailSchema.parse(suspended.json()).status).toBe('suspended');

      const queuedBefore = outbound.jobs.length;
      const text = await send(a, conversationId, { text: 'Hello again' });
      expect(text.statusCode).toBe(403);
      expect(text.json()).toMatchObject({
        error: {
          code: 'WORKSPACE_SUSPENDED',
          message: 'This workspace is suspended, so messages cannot be sent. Contact support.',
        },
      });
      const template = await send(a, conversationId, {
        template: { id: uuidv7(), variables: [] },
      });
      expect(template.statusCode).toBe(403);
      const retry = await call(
        'POST',
        `/v1/conversations/${conversationId}/messages/${uuidv7()}/retry`,
        a.owner,
        { workspaceId: a.id },
      );
      expect(retry.statusCode).toBe(403);
      expect(outbound.jobs.length).toBe(queuedBefore);

      // Sign-in and reading still work, and the web app sees the status.
      expect(await login(a.email)).toEqual(expect.any(String));
      const workspace = await call('GET', '/v1/workspace', a.owner, { workspaceId: a.id });
      expect(workspace.json()).toMatchObject({ status: 'suspended' });
      expect(
        (await call('GET', `/v1/conversations/${conversationId}`, a.owner, { workspaceId: a.id }))
          .statusCode,
      ).toBe(200);

      // Twice is a conflict.
      const again = await call('POST', `/admin/tenants/${a.id}/suspend`, superToken, {
        payload: { reason: 'Again' },
      });
      expect(again.statusCode).toBe(409);

      const restored = await call('POST', `/admin/tenants/${a.id}/unsuspend`, superToken, {
        payload: { reason: 'Chargeback resolved' },
      });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(adminTenantDetailSchema.parse(restored.json()).status).toBe(before);
      const [row] = await q<{ status: string; status_before_suspend: string | null }>(
        `SELECT status, status_before_suspend FROM tenants WHERE id = $1`,
        [a.id],
      );
      expect(row).toEqual({ status: before, status_before_suspend: null });
      expect((await send(a, conversationId, { text: 'Back' })).statusCode).toBe(201);
      expect(
        (
          await call('POST', `/admin/tenants/${a.id}/unsuspend`, superToken, {
            payload: { reason: 'Again' },
          })
        ).statusCode,
      ).toBe(409);
    });
  });

  describe('AC: every action writes a platform audit entry with its reason', () => {
    it('suspend and unsuspend each wrote one entry with before, after, reason and admin', async () => {
      const rows = await q<{
        action: string;
        admin_id: string;
        before: unknown;
        after: unknown;
        reason: string;
        ip: string | null;
      }>(
        `SELECT action, admin_id, before, after, reason, ip FROM platform_audit_logs
         WHERE tenant_id = $1 AND action IN ('tenant.suspend', 'tenant.unsuspend')
         ORDER BY created_at`,
        [a.id],
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        action: 'tenant.suspend',
        admin_id: superId,
        before: { status: expect.any(String) },
        after: { status: 'suspended' },
        reason: 'Chargeback under review',
      });
      expect(rows[0]!.ip).toBeTruthy();
      expect(rows[1]).toMatchObject({
        action: 'tenant.unsuspend',
        before: { status: 'suspended' },
        reason: 'Chargeback resolved',
      });
    });

    it('sets and clears the note, each with an entry; a missing or short reason is 422', async () => {
      const set = await call('PUT', `/admin/tenants/${b.id}/note`, supportToken, {
        payload: { note: 'Pilot customer, call before changes', reason: 'Onboarding call' },
      });
      expect(set.statusCode, set.body).toBe(200);
      expect(adminTenantDetailSchema.parse(set.json()).internalNote).toBe(
        'Pilot customer, call before changes',
      );
      const cleared = await call('PUT', `/admin/tenants/${b.id}/note`, superToken, {
        payload: { note: '', reason: 'No longer a pilot' },
      });
      expect(adminTenantDetailSchema.parse(cleared.json()).internalNote).toBeNull();
      const entries = await q<{ before: unknown; after: unknown }>(
        `SELECT before, after FROM platform_audit_logs WHERE tenant_id = $1 AND action = 'tenant.note'
         ORDER BY created_at`,
        [b.id],
      );
      expect(entries).toEqual([
        { before: { note: null }, after: { note: 'Pilot customer, call before changes' } },
        { before: { note: 'Pilot customer, call before changes' }, after: { note: null } },
      ]);

      for (const payload of [{ note: 'x' }, { note: 'x', reason: 'no' }]) {
        const res = await call('PUT', `/admin/tenants/${b.id}/note`, superToken, { payload });
        expect(res.statusCode).toBe(422);
      }
      expect(
        (await call('POST', `/admin/tenants/${b.id}/suspend`, superToken, { payload: {} }))
          .statusCode,
      ).toBe(422);
    });

    it('lists the audit log newest first, filtered by tenant and action', async () => {
      const res = await call('GET', `/admin/audit-logs?tenantId=${a.id}`, financeToken);
      expect(res.statusCode, res.body).toBe(200);
      const list = adminAuditListSchema.parse(res.json());
      expect(list.items.map((e) => e.action).slice(0, 2)).toEqual([
        'tenant.unsuspend',
        'tenant.suspend',
      ]);
      expect(list.items[0]).toMatchObject({ tenantName: expect.stringMatching(/^Alpha/) });
      const notes = adminAuditListSchema.parse(
        (await call('GET', '/admin/audit-logs?action=tenant.note', superToken)).json(),
      );
      expect(notes.items.every((e) => e.action === 'tenant.note')).toBe(true);
      expect(notes.items.length).toBeGreaterThanOrEqual(2);
      const detail = adminTenantDetailSchema.parse(
        (await call('GET', `/admin/tenants/${a.id}`, superToken)).json(),
      );
      expect(detail.recentActions[0]).toMatchObject({ action: 'tenant.unsuspend' });
    });
  });

  describe('permissions by role', () => {
    it('support cannot suspend or replay; finance only views tenants and the audit log', async () => {
      const suspend = await call('POST', `/admin/tenants/${b.id}/suspend`, supportToken, {
        payload: { reason: 'Trying' },
      });
      expect(suspend.statusCode).toBe(403);
      const replay = await call('POST', '/admin/webhook-events/replay', supportToken, {
        payload: { ids: [uuidv7()], reason: 'Trying' },
      });
      expect(replay.statusCode).toBe(403);
      expect((await call('GET', '/admin/webhook-events', supportToken)).statusCode).toBe(200);
      expect((await call('GET', '/admin/tenants', financeToken)).statusCode).toBe(200);
      expect((await call('GET', '/admin/webhook-events', financeToken)).statusCode).toBe(403);
      expect((await call('GET', '/admin/channels/health', financeToken)).statusCode).toBe(403);
      expect(
        (
          await call('PUT', `/admin/tenants/${b.id}/note`, financeToken, {
            payload: { note: 'x', reason: 'Trying' },
          })
        ).statusCode,
      ).toBe(403);
    });
  });

  describe('webhook events and replay', () => {
    let routed: string;
    let unrouted: string;
    const asset = String(Date.now());

    beforeAll(async () => {
      routed = await storeEvent(a.id, { wa_phone_number: ['1111'] });
      unrouted = await storeEvent(null, { wa_phone_number: [asset] });
      await q(`UPDATE webhook_events SET error = 'unrouted' WHERE id = $1`, [unrouted]);
    });

    it('lists events without payloads, filters unrouted, by tenant and by asset id', async () => {
      const all = adminWebhookListSchema.parse(
        (await call('GET', '/admin/webhook-events', supportToken)).json(),
      );
      expect(all.items.map((e) => e.id).slice(0, 2)).toEqual([unrouted, routed]);
      expect(all.items[0]).not.toHaveProperty('payload');
      expect(all.items[1]).toMatchObject({ tenantId: a.id, tenantName: expect.any(String) });

      const onlyUnrouted = adminWebhookListSchema.parse(
        (await call('GET', '/admin/webhook-events?unrouted=true', superToken)).json(),
      );
      expect(onlyUnrouted.items.every((e) => e.tenantId === null)).toBe(true);
      expect(onlyUnrouted.items.map((e) => e.id)).toContain(unrouted);
      // A delivery the worker shared out over several workspaces has no single tenant either, but
      // nothing is wrong with it.
      const shared = await storeEvent(null, { wa_phone_number: ['1111', '2222'] });
      const listed = async (only: boolean) =>
        adminWebhookListSchema
          .parse((await call('GET', `/admin/webhook-events?unrouted=${only}`, superToken)).json())
          .items.map((e) => e.id);
      await q(`UPDATE webhook_events SET processed_at = NULL WHERE id = $1`, [shared]);
      expect(await listed(true)).toContain(shared);
      await q(`UPDATE webhook_events SET processed_at = now() WHERE id = $1`, [shared]);
      expect(await listed(true)).not.toContain(shared);
      expect(await listed(false)).toEqual(expect.arrayContaining([shared, routed]));
      await q(`DELETE FROM webhook_events WHERE id = $1`, [shared]);
      const ofA = adminWebhookListSchema.parse(
        (await call('GET', `/admin/webhook-events?tenantId=${a.id}`, superToken)).json(),
      );
      expect(ofA.items.map((e) => e.id)).toEqual([routed]);
      const byAsset = adminWebhookListSchema.parse(
        (await call('GET', `/admin/webhook-events?assetId=${asset}`, superToken)).json(),
      );
      expect(byAsset.items.map((e) => e.id)).toEqual([unrouted]);
    });

    it('shows one event with its payload', async () => {
      const res = await call('GET', `/admin/webhook-events/${routed}`, supportToken);
      expect(res.statusCode, res.body).toBe(200);
      expect(adminWebhookDetailSchema.parse(res.json()).payload).toEqual({
        object: 'whatsapp_business_account',
      });
      expect((await call('GET', `/admin/webhook-events/${uuidv7()}`, superToken)).statusCode).toBe(
        404,
      );
    });

    it('AC: replays by ids and by range, with one audit entry each', async () => {
      const byIds = await call('POST', '/admin/webhook-events/replay', superToken, {
        payload: { ids: [routed, routed, uuidv7()], reason: 'Missed while the worker was down' },
      });
      expect(byIds.statusCode, byIds.body).toBe(202);
      expect(byIds.json()).toEqual({ queued: 1 });
      expect(replays.batches.at(-1)).toEqual([routed]);

      const from = new Date(Date.now() - 60_000).toISOString();
      const to = new Date(Date.now() + 60_000).toISOString();
      const byRange = await call('POST', '/admin/webhook-events/replay', superToken, {
        payload: { from, to, tenantId: a.id, reason: 'Range replay' },
      });
      expect(byRange.statusCode, byRange.body).toBe(202);
      expect(byRange.json()).toEqual({ queued: 1 });
      expect(replays.batches.at(-1)).toEqual([routed]);

      const entries = await q<{ reason: string; after: { queued: number } }>(
        `SELECT reason, after FROM platform_audit_logs WHERE action = 'webhook.replay'
         ORDER BY created_at`,
      );
      expect(entries.map((e) => [e.reason, e.after.queued])).toEqual([
        ['Missed while the worker was down', 1],
        ['Range replay', 1],
      ]);
    });

    it('refuses a range over 500 events with 422 and queues nothing', async () => {
      const start = new Date(Date.now() + 3_600_000);
      await q(
        `INSERT INTO webhook_events (id, source, tenant_id, external_ids, payload, created_at)
         SELECT gen_random_uuid(), 'meta', $1, '{}', '{}', $2::timestamptz + (g || ' ms')::interval
         FROM generate_series(1, 501) g`,
        [b.id, start],
      );
      const batches = replays.batches.length;
      const res = await call('POST', '/admin/webhook-events/replay', superToken, {
        payload: {
          from: start.toISOString(),
          to: new Date(start.getTime() + 60_000).toISOString(),
          reason: 'Too many',
        },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
      expect(replays.batches.length).toBe(batches);
      // An inverted range is refused by the schema.
      expect(
        (
          await call('POST', '/admin/webhook-events/replay', superToken, {
            payload: { from: start.toISOString(), to: start.toISOString(), reason: 'Backwards' },
          })
        ).statusCode,
      ).toBe(422);
    });
  });

  it('the real queue adds one meta.event job per event with replay and a fresh id', async () => {
    const real = new BullAdminReplayQueue(inject('valkeyUrl'));
    const reader = new Queue(META_QUEUE, { connection: { url: inject('valkeyUrl') } });
    const id = uuidv7();
    try {
      await real.replay([id]);
      const jobs = (await reader.getJobs(['waiting', 'delayed', 'prioritized'])).filter(
        (j) => j.data?.webhookEventId === id,
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.name).toBe('meta.event');
      expect(jobs[0]!.data).toEqual({ webhookEventId: id, replay: true });
      expect(jobs[0]!.id).toMatch(new RegExp(`^replay-${id}-\\d+$`));
      await jobs[0]!.remove();
    } finally {
      await real.onApplicationShutdown();
      await reader.close();
    }
  });

  it('AC: channel health lists channels needing attention across workspaces', async () => {
    const soon = new Date(Date.now() + 2 * 24 * 3600 * 1000);
    const late = new Date(Date.now() + 40 * 24 * 3600 * 1000);
    const flagged = await seedChannel(t.db.adminUrl, b.id, 'Beta flagged');
    await q(
      `UPDATE channels SET status = 'needs_attention', status_reason = 'token_invalid' WHERE id = $1`,
      [flagged],
    );
    await q(`UPDATE channels SET token_expires_at = $2, external_meta = $3 WHERE id = $1`, [
      channelA,
      soon,
      JSON.stringify({ wabaId: '1', quality: 'YELLOW' }),
    ]);
    const healthy = await seedChannel(t.db.adminUrl, b.id, 'Beta healthy');
    await q(`UPDATE channels SET token_expires_at = $2 WHERE id = $1`, [healthy, late]);

    const res = await call('GET', '/admin/channels/health', supportToken);
    expect(res.statusCode, res.body).toBe(200);
    const items = adminChannelHealthSchema.parse(res.json()).items;
    const byId = new Map(items.map((i) => [i.channelId, i]));
    expect(byId.get(flagged)).toMatchObject({ tenantId: b.id, issues: ['needs_attention'] });
    expect(byId.get(channelA)).toMatchObject({
      tenantId: a.id,
      issues: ['token_expiring', 'quality_low'],
    });
    expect(byId.has(healthy)).toBe(false);
  });
});
