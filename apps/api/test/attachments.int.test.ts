import { randomUUID } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { samplePng } from '@setubandh/meta-sandbox';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedAttachment } from './support/inbox';

// M1-18: GET /v1/attachments/:id hands out a short-lived signed URL for stored message media.
const PASSWORD = 'correct horse battery staple';

interface Actor {
  token: string;
}

describe('attachments: signed media URLs (M1-18)', () => {
  let t: AuthTestApp;
  let owner: Actor;
  let agent: Actor;
  let workspaceId: string;
  let ownerMembershipId: string;
  let s3: S3Client;
  const png = samplePng(3);

  const ip = () => `10.81.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (method: 'GET' | 'POST', url: string, actor: Actor | null, payload?: object) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
        ...(actor ? { 'x-workspace-id': workspaceId } : {}),
      },
    });
  const login = async (email: string) => ({
    token: (await call('POST', '/v1/auth/login', null, { email, password: PASSWORD })).json<{
      accessToken: string;
    }>().accessToken,
  });
  const putObject = (key: string, body: Buffer, mime: string) =>
    s3.send(
      new PutObjectCommand({
        Bucket: inject('s3').bucket,
        Key: key,
        Body: body,
        ContentType: mime,
      }),
    );

  beforeAll(async () => {
    t = await bootAuthApi();
    const s3Info = inject('s3');
    s3 = new S3Client({
      endpoint: s3Info.endpoint,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: s3Info.accessKey, secretAccessKey: s3Info.secretKey },
    });
    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      name: 'Owner',
      email,
      password: PASSWORD,
      workspaceName: 'Shop',
      acceptedTerms: true,
    });
    owner = await login(email);
    workspaceId = (
      await t.app.inject({
        method: 'GET',
        url: '/v1/workspaces',
        headers: { authorization: `Bearer ${owner.token}` },
      })
    ).json<{ workspaces: { id: string }[] }>().workspaces[0]!.id;
    // Verified owner, so invitations can be sent.
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) });
    const agentEmail = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', owner, { email: agentEmail, role: 'agent' });
    await call('POST', '/v1/auth/accept-invite', null, {
      token: t.outbox.tokenFor(agentEmail),
      name: 'Agent',
      password: PASSWORD,
    });
    agent = await login(agentEmail);
    const members = (await call('GET', '/v1/members', owner)).json<{
      members: { id: string; email: string }[];
    }>().members;
    ownerMembershipId = members.find((m) => m.email === email)!.id;
  }, 120_000);

  afterAll(async () => {
    s3?.destroy();
    await t?.close();
  });

  it('AC: returns a 5-minute signed URL that serves the stored bytes inline', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    await putObject(seeded.storageKey, png, 'image/png');

    const res = await call('GET', `/v1/attachments/${seeded.attachmentId}`, owner);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ url: string; mime: string; kind: string; filename: string | null }>();
    expect(body).toMatchObject({ mime: 'image/png', kind: 'image', filename: null });
    const url = new URL(body.url);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.pathname).toContain(`tenants/${workspaceId}/attachments/`);

    const file = await fetch(body.url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(file.headers.get('content-disposition')).toBe('inline');
    expect(Buffer.from(await file.arrayBuffer()).equals(png)).toBe(true);
  });

  it('serves types a browser could run (SVG) as a download, never inline', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId, { mime: 'image/svg+xml' });
    await putObject(seeded.storageKey, Buffer.from('<svg/>'), 'image/svg+xml');
    const res = await call('GET', `/v1/attachments/${seeded.attachmentId}`, owner);
    const file = await fetch(res.json<{ url: string }>().url);
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename=/);
  });

  it('answers 409 MEDIA_NOT_READY while the media is being copied, or when it failed', async () => {
    const pending = await seedAttachment(t.db.adminUrl, workspaceId, { status: 'pending' });
    const res = await call('GET', `/v1/attachments/${pending.attachmentId}`, owner);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('MEDIA_NOT_READY');

    const failed = await seedAttachment(t.db.adminUrl, workspaceId, { status: 'failed' });
    const failedRes = await call('GET', `/v1/attachments/${failed.attachmentId}`, owner);
    expect(failedRes.statusCode).toBe(409);
    expect(failedRes.json().error.message).toBe(
      'This file could not be downloaded from the channel.',
    );
  });

  it('lets an agent see unassigned conversations, but not one assigned to someone else', async () => {
    const unassigned = await seedAttachment(t.db.adminUrl, workspaceId, { status: 'pending' });
    expect(
      (await call('GET', `/v1/attachments/${unassigned.attachmentId}`, agent)).statusCode,
    ).toBe(409);
    const others = await seedAttachment(t.db.adminUrl, workspaceId, {
      assigneeMembershipId: ownerMembershipId,
    });
    const res = await call('GET', `/v1/attachments/${others.attachmentId}`, agent);
    expect(res.statusCode).toBe(404);
    expect((await call('GET', `/v1/attachments/${others.attachmentId}`, owner)).statusCode).toBe(
      200,
    );
  });

  it('answers 404 for an unknown id, 422 for a malformed one and 401 without a session', async () => {
    expect((await call('GET', `/v1/attachments/${randomUUID()}`, owner)).statusCode).toBe(404);
    expect((await call('GET', '/v1/attachments/not-a-uuid', owner)).statusCode).toBe(422);
    expect((await call('GET', `/v1/attachments/${randomUUID()}`, null)).statusCode).toBe(401);
  });
});
