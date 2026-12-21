import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  contactResponseSchema,
  type ContactResponse,
  type ConversationListResponse,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { parseAppEvent, seedChannel, seedConversation } from './support/inbox';

// M1-27: GET and PATCH /v1/contacts/:id, the contact panel.
const PASSWORD = 'correct horse battery staple';

interface Member {
  token: string;
  membershipId: string;
}

describe('contacts: the contact panel (M1-27)', () => {
  let t: AuthTestApp;
  let workspaceId: string;
  let whatsapp: string;
  let instagram: string;
  let messenger: string;
  let owner: Member;
  let asha: Member;
  let ravi: Member;
  let subscriber: Redis;
  const published: Record<string, unknown>[] = [];

  const ip = () => `10.87.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    token: string | null,
    payload?: object,
    workspace: string | undefined = workspaceId,
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(workspace ? { 'x-workspace-id': workspace } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { email, password: PASSWORD }, '')).json<{
      accessToken: string;
    }>().accessToken;
  const invite = async (name: string): Promise<Member> => {
    const email = `${randomUUID()}@example.com`;
    expect(
      (await call('POST', '/v1/invitations', owner.token, { email, role: 'agent' })).statusCode,
    ).toBe(201);
    await call(
      'POST',
      '/v1/auth/accept-invite',
      null,
      { token: t.outbox.tokenFor(email), name, password: PASSWORD },
      '',
    );
    const token = await login(email);
    const members = (await call('GET', '/v1/members', token)).json<{
      members: { id: string; email: string }[];
    }>().members;
    return { token, membershipId: members.find((m) => m.email === email)!.id };
  };
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);
  const channelOf = async (type: 'instagram' | 'messenger', name: string) => {
    const id = await seedChannel(t.db.adminUrl, workspaceId, name);
    await q(`UPDATE channels SET type = $2 WHERE id = $1`, [id, type]);
    return id;
  };
  const identity = (
    contactId: string,
    channelId: string,
    type: string,
    externalId: string,
    profile: object,
  ) =>
    q(
      `INSERT INTO contact_identities (id, tenant_id, contact_id, channel_type, channel_id, external_id, profile)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [uuidv7(), workspaceId, contactId, type, channelId, externalId, JSON.stringify(profile)],
    );
  /** Another conversation of the same contact on a channel, `minutesAgo` old. */
  const conversationFor = async (
    contactId: string,
    channelId: string,
    minutesAgo: number,
    assignee: string | null = null,
    status = 'resolved',
  ) => {
    const id = uuidv7();
    await q(
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, assignee_membership_id, status,
         last_activity_at, last_message_preview)
       VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(mins => $7), 'Earlier chat')`,
      [id, workspaceId, channelId, contactId, assignee, status, minutesAgo],
    );
    return id;
  };
  const getContact = (who: Member, id: string) => call('GET', `/v1/contacts/${id}`, who.token);
  const patch = (who: Member, id: string, body: object) =>
    call('PATCH', `/v1/contacts/${id}`, who.token, body);

  beforeAll(async () => {
    t = await bootAuthApi();
    const email = `${randomUUID()}@example.com`;
    await call(
      'POST',
      '/v1/auth/signup',
      null,
      { name: 'Owner', email, password: PASSWORD, workspaceName: 'Shop', acceptedTerms: true },
      '',
    );
    const token = await login(email);
    workspaceId = (await call('GET', '/v1/workspaces', token, undefined, '')).json<{
      workspaces: { id: string }[];
    }>().workspaces[0]!.id;
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) }, '');
    const members = (await call('GET', '/v1/members', token)).json<{
      members: { id: string }[];
    }>().members;
    owner = { token, membershipId: members[0]!.id };
    asha = await invite('Agent Asha');
    ravi = await invite('Agent Ravi');
    whatsapp = await seedChannel(t.db.adminUrl, workspaceId, 'Boutique WhatsApp');
    instagram = await channelOf('instagram', '@boutique');
    messenger = await channelOf('messenger', 'Boutique Page');

    subscriber = new Redis(inject('valkeyUrl'));
    await subscriber.subscribe(APP_EVENTS_CHANNEL);
    subscriber.on('message', (_c: string, message: string) => {
      const event = parseAppEvent(message);
      if (event?.tenantId === workspaceId) published.push(event);
    });
  }, 120_000);

  afterAll(async () => {
    subscriber?.disconnect();
    await t?.close();
  });

  /** A contact known on all three channels, with three conversations. */
  let seq = 0;
  const seedContact = async (assignee: string | null = null) => {
    seq += 1;
    const wa = `9198765${String(43210 + seq)}`;
    const seeded = await seedConversation(t.db.adminUrl, workspaceId, {
      channelId: whatsapp,
      contactName: 'Riya Sharma',
      phone: `+${wa}`,
      texts: ['Is the blue kurta back?'],
      assigneeMembershipId: assignee,
    });
    await identity(seeded.contactId, whatsapp, 'whatsapp', wa, { name: 'Riya' });
    await identity(seeded.contactId, instagram, 'instagram', `1784140000${seq}`, {
      name: 'Riya S',
      username: 'riya.styles',
    });
    await identity(seeded.contactId, messenger, 'messenger', `2400000000${seq}`, {
      name: 'Riya Sharma',
    });
    const older = await conversationFor(seeded.contactId, instagram, 60 * 24);
    const oldest = await conversationFor(seeded.contactId, messenger, 60 * 48);
    return { ...seeded, older, oldest, phone: `+${wa}` };
  };

  describe('the panel (plan §4.4, FR-INBOX-48)', () => {
    it('returns the identities, tags, first seen and conversations newest first', async () => {
      const c = await seedContact();
      await q(`UPDATE contacts SET tags = '{VIP,Bridal}' WHERE id = $1`, [c.contactId]);
      const res = await getContact(owner, c.contactId);
      expect(res.statusCode).toBe(200);
      const body = contactResponseSchema.parse(res.json());
      expect(body).toMatchObject({
        id: c.contactId,
        name: 'Riya Sharma',
        phone: c.phone,
        tags: ['VIP', 'Bridal'],
      });
      expect(Date.parse(body.firstSeenAt)).toBeGreaterThan(Date.now() - 60_000);
      expect(body.identities).toEqual([
        { channelType: 'whatsapp', channelName: 'Boutique WhatsApp', value: c.phone },
        { channelType: 'instagram', channelName: '@boutique', value: '@riya.styles' },
        { channelType: 'messenger', channelName: 'Boutique Page', value: 'Riya Sharma' },
      ]);
      expect(body.conversations.map((x) => x.id)).toEqual([c.conversationId, c.older, c.oldest]);
      expect(body.conversations[1]).toMatchObject({
        status: 'resolved',
        channel: { id: instagram, type: 'instagram', name: '@boutique' },
        lastMessagePreview: 'Earlier chat',
      });
    });

    it('shows an Agent only the conversations they may see', async () => {
      const c = await seedContact(asha.membershipId);
      // Assigned to Ravi: Asha may not see it, so it is not listed for her.
      const ravis = await conversationFor(c.contactId, whatsapp, 10, ravi.membershipId);
      const asAsha = contactResponseSchema.parse((await getContact(asha, c.contactId)).json());
      expect(asAsha.conversations.map((x) => x.id)).toEqual([c.conversationId, c.older, c.oldest]);
      const asOwner = contactResponseSchema.parse((await getContact(owner, c.contactId)).json());
      expect(asOwner.conversations.map((x) => x.id)).toContain(ravis);
    });

    it('is not found without a visible conversation, or when it does not exist', async () => {
      const hidden = await seedConversation(t.db.adminUrl, workspaceId, {
        channelId: whatsapp,
        assigneeMembershipId: ravi.membershipId,
      });
      expect((await getContact(asha, hidden.contactId)).statusCode).toBe(404);
      expect((await patch(asha, hidden.contactId, { name: 'Taken over' })).statusCode).toBe(404);
      expect((await getContact(owner, uuidv7())).statusCode).toBe(404);
      expect((await call('GET', '/v1/contacts/not-a-uuid', owner.token)).statusCode).toBe(422);
    });
  });

  describe('AC: editing the name updates the list and thread header live', () => {
    it('saves the name, protects it from WhatsApp and tells every conversation', async () => {
      const c = await seedContact();
      published.length = 0;
      const res = await patch(owner, c.contactId, { name: '  Riya Sharma (Surat) ' });
      expect(res.statusCode).toBe(200);
      expect(res.json<ContactResponse>().name).toBe('Riya Sharma (Surat)');
      const [row] = await q<{ name: string; name_edited: boolean }>(
        `SELECT name, name_edited FROM contacts WHERE id = $1`,
        [c.contactId],
      );
      expect(row).toEqual({ name: 'Riya Sharma (Surat)', name_edited: true });

      // The list row and the open conversation read the new name.
      const list = (
        await call('GET', '/v1/conversations', owner.token)
      ).json<ConversationListResponse>();
      expect(list.data.find((x) => x.id === c.conversationId)?.contact.name).toBe(
        'Riya Sharma (Surat)',
      );
      const header = (
        await call('GET', `/v1/conversations/${c.conversationId}`, owner.token)
      ).json<{
        contact: { name: string };
      }>();
      expect(header.contact.name).toBe('Riya Sharma (Surat)');

      // One conversation.changed per conversation of the contact, ids only.
      await expect
        .poll(() => published.filter((e) => e.type === 'conversation.changed').length)
        .toBe(3);
      expect(
        published
          .filter((e) => e.type === 'conversation.changed')
          .map((e) => e.conversationId)
          .sort(),
      ).toEqual([c.conversationId, c.older, c.oldest].sort());
      expect(JSON.stringify(published)).not.toContain('Surat');
    });

    it('saves tags alone, keeps the name unprotected, and lets an Agent edit', async () => {
      const c = await seedContact(asha.membershipId);
      const res = await patch(asha, c.contactId, { tags: ['VIP', 'vip ', 'Repeat'] });
      expect(res.statusCode).toBe(200);
      expect(res.json<ContactResponse>().tags).toEqual(['VIP', 'Repeat']);
      const [row] = await q<{ tags: string[]; name_edited: boolean }>(
        `SELECT tags, name_edited FROM contacts WHERE id = $1`,
        [c.contactId],
      );
      expect(row).toEqual({ tags: ['VIP', 'Repeat'], name_edited: false });
    });

    it('refuses invalid edits', async () => {
      const c = await seedContact();
      for (const body of [
        {},
        { name: '' },
        { tags: ['x'.repeat(33)] },
        { name: 'Riya', phone: '+91' },
      ]) {
        expect((await patch(owner, c.contactId, body)).statusCode).toBe(422);
      }
    });
  });
});
