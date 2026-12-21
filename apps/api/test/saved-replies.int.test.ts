import { randomUUID } from 'node:crypto';
import { savedReplyListResponseSchema, savedReplySchema, type SavedReply } from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-21 slice 4: saved replies, shared and personal (FR-INBOX-47), `/v1/canned-responses`.
const PASSWORD = 'correct horse battery staple';

describe('saved replies (M1-21)', () => {
  let t: AuthTestApp;
  let ws: {
    id: string;
    owner: string;
    admin: string;
    asha: string;
    bhavin: string;
    viewer: string;
  };

  const ip = () => `10.85.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    token: string | null,
    options: { workspaceId?: string; payload?: object } = {},
  ) =>
    t.app.inject({
      method,
      url,
      payload: options.payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.workspaceId ? { 'x-workspace-id': options.workspaceId } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { payload: { email, password: PASSWORD } })).json<{
      accessToken: string;
    }>().accessToken;
  const invite = async (owner: string, workspaceId: string, role: string, name: string) => {
    const email = `${randomUUID()}@example.com`;
    const sent = await call('POST', '/v1/invitations', owner, {
      workspaceId,
      payload: { email, role },
    });
    expect(sent.statusCode, sent.body).toBe(201);
    await call('POST', '/v1/auth/accept-invite', null, {
      payload: { token: t.outbox.tokenFor(email), name, password: PASSWORD },
    });
    return login(email);
  };

  const list = async (token: string) => {
    const res = await call('GET', '/v1/canned-responses', token, { workspaceId: ws.id });
    expect(res.statusCode, res.body).toBe(200);
    return savedReplyListResponseSchema.parse(res.json()).data;
  };
  const create = (token: string, payload: object) =>
    call('POST', '/v1/canned-responses', token, { workspaceId: ws.id, payload });
  const created = async (token: string, payload: object): Promise<SavedReply> => {
    const res = await create(token, payload);
    expect(res.statusCode, res.body).toBe(201);
    return savedReplySchema.parse(res.json());
  };
  const patch = (token: string, id: string, payload: object) =>
    call('PATCH', `/v1/canned-responses/${id}`, token, { workspaceId: ws.id, payload });
  const remove = (token: string, id: string) =>
    call('DELETE', `/v1/canned-responses/${id}`, token, { workspaceId: ws.id });
  const shortcuts = (rows: SavedReply[]) => rows.map((r) => `${r.scope}:${r.shortcut}`);

  beforeAll(async () => {
    t = await bootAuthApi();
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      payload: {
        name: 'Owner',
        email,
        password: PASSWORD,
        workspaceName: 'Shop',
        acceptedTerms: true,
      },
    });
    const owner = await login(email);
    const id = (await call('GET', '/v1/workspaces', owner)).json<{ workspaces: { id: string }[] }>()
      .workspaces[0]!.id;
    await call('POST', '/v1/auth/verify-email', null, {
      payload: { token: t.outbox.tokenFor(email) },
    });
    ws = {
      id,
      owner,
      admin: await invite(owner, id, 'admin', 'Admin Anu'),
      asha: await invite(owner, id, 'agent', 'Agent Asha'),
      bhavin: await invite(owner, id, 'agent', 'Agent Bhavin'),
      viewer: await invite(owner, id, 'agent', 'Viewer Vik'),
    };
    // Invitations offer admin and agent only; a viewer (no permissions) is set directly.
    await adminQuery(
      t.db.adminUrl,
      `UPDATE memberships SET role = 'viewer' WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE name = 'Viewer Vik' ORDER BY created_at DESC LIMIT 1)`,
      [id],
    );
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it('AC: shared replies reach everyone; a personal reply only its owner', async () => {
    const shared = await created(ws.owner, {
      shortcut: '/Thanks',
      body: 'Thank you {{contact.first_name}}! {{agent.name}}',
      scope: 'shared',
    });
    // The shortcut is normalised; variables are stored as typed and filled in the composer.
    expect(shared).toMatchObject({
      shortcut: 'thanks',
      body: 'Thank you {{contact.first_name}}! {{agent.name}}',
      scope: 'shared',
      canEdit: true,
    });
    const mine = await created(ws.asha, {
      shortcut: 'pickup',
      body: 'Pickup at 5.',
      scope: 'personal',
    });
    expect(mine).toMatchObject({ scope: 'personal', canEdit: true });

    const forAsha = await list(ws.asha);
    expect(shortcuts(forAsha)).toEqual(['personal:pickup', 'shared:thanks']);
    // An agent uses the shared reply but cannot change it.
    expect(forAsha.find((r) => r.scope === 'shared')!.canEdit).toBe(false);
    expect(shortcuts(await list(ws.bhavin))).toEqual(['shared:thanks']);
    expect(shortcuts(await list(ws.owner))).toEqual(['shared:thanks']);
    // A viewer can read the shared replies (nothing to send them with yet).
    expect(shortcuts(await list(ws.viewer))).toEqual(['shared:thanks']);
  });

  it('AC: shared replies need manage_shared; personal ones manage_own', async () => {
    expect(
      (await create(ws.asha, { shortcut: 'promo', body: 'x', scope: 'shared' })).statusCode,
    ).toBe(403);
    expect(
      (await create(ws.viewer, { shortcut: 'mine', body: 'x', scope: 'personal' })).statusCode,
    ).toBe(403);
    const byAdmin = await created(ws.admin, {
      shortcut: 'hours',
      body: '10 to 7',
      scope: 'shared',
    });
    expect((await patch(ws.asha, byAdmin.id, { body: 'changed' })).statusCode).toBe(403);
    expect((await remove(ws.asha, byAdmin.id)).statusCode).toBe(403);
    const edited = await patch(ws.owner, byAdmin.id, { body: '10 to 8, Sunday closed' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ body: '10 to 8, Sunday closed', shortcut: 'hours' });
  });

  it('another member’s personal reply does not exist for you (404), even for the owner', async () => {
    const mine = await created(ws.bhavin, {
      shortcut: 'size',
      body: 'Size chart',
      scope: 'personal',
    });
    for (const token of [ws.asha, ws.owner]) {
      expect((await patch(token, mine.id, { body: 'x' })).statusCode).toBe(404);
      expect((await remove(token, mine.id)).statusCode).toBe(404);
    }
    expect((await patch(ws.bhavin, mine.id, { shortcut: 'sizes' })).json()).toMatchObject({
      shortcut: 'sizes',
      body: 'Size chart',
    });
    expect((await remove(ws.bhavin, mine.id)).statusCode).toBe(204);
    expect((await remove(ws.bhavin, mine.id)).statusCode).toBe(404);
    expect(shortcuts(await list(ws.bhavin))).not.toContain('personal:sizes');
  });

  it('a shortcut is unique within its scope: 409 says so; other scopes may reuse it', async () => {
    await created(ws.owner, {
      shortcut: 'cod',
      body: 'Cash on delivery is fine.',
      scope: 'shared',
    });
    const dup = await create(ws.admin, { shortcut: 'COD', body: 'again', scope: 'shared' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({
      error: {
        code: 'CONFLICT',
        message: 'There is already a saved reply with the shortcut /cod. Choose another shortcut.',
      },
    });
    // Personal replies of two agents, and a shared one, may share a shortcut.
    await created(ws.asha, { shortcut: 'cod', body: 'Mine', scope: 'personal' });
    const bhavins = await created(ws.bhavin, {
      shortcut: 'cod',
      body: 'Mine too',
      scope: 'personal',
    });
    await created(ws.bhavin, { shortcut: 'emi', body: 'EMI', scope: 'personal' });
    expect((await patch(ws.bhavin, bhavins.id, { shortcut: 'emi' })).statusCode).toBe(409);
  });

  it('validates input with 422: shortcut, unknown variables, unknown fields', async () => {
    const cases = [
      { shortcut: 'two words', body: 'x', scope: 'personal' },
      { shortcut: 'ok', body: 'Hi {{contact.name}}', scope: 'personal' },
      { shortcut: 'ok', body: '   ', scope: 'personal' },
      { shortcut: 'ok', body: 'x', scope: 'team' },
      { shortcut: 'ok', body: 'x', scope: 'personal', ownerMembershipId: randomUUID() },
    ];
    for (const payload of cases) {
      expect((await create(ws.asha, payload)).statusCode, JSON.stringify(payload)).toBe(422);
    }
    expect((await patch(ws.asha, randomUUID(), {})).statusCode).toBe(422);
    expect((await patch(ws.asha, 'not-a-uuid', { body: 'x' })).statusCode).toBe(422);
    expect(
      (await call('GET', '/v1/canned-responses', null, { workspaceId: ws.id })).statusCode,
    ).toBe(401);
  });
});
