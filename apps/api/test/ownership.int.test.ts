import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  conversationListItemSchema,
  type ConversationListItem,
  type MessageListResponse,
} from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { overrideLimit } from './support/limits';
import { parseAppEvent, seedChannel, seedConversation } from './support/inbox';

// M1-23: POST /v1/conversations/:id/assign and PATCH /v1/conversations/:id (resolve / reopen).
const PASSWORD = 'correct horse battery staple';

interface Member {
  token: string;
  membershipId: string;
}

describe('ownership: assignment and status (M1-23)', () => {
  let t: AuthTestApp;
  let workspaceId: string;
  let channel: string;
  let owner: Member;
  let admin: Member;
  let asha: Member;
  let ravi: Member;
  let subscriber: Redis;
  const published: Record<string, unknown>[] = [];

  const ip = () => `10.86.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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
  const invite = async (role: 'admin' | 'agent', name: string): Promise<Member> => {
    const email = `${randomUUID()}@example.com`;
    expect((await call('POST', '/v1/invitations', owner.token, { email, role })).statusCode).toBe(
      201,
    );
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
  const newConversation = async (assignee: string | null = null) =>
    (
      await seedConversation(t.db.adminUrl, workspaceId, {
        channelId: channel,
        texts: ['Is the indigo kurta in stock?'],
        assigneeMembershipId: assignee,
      })
    ).conversationId;
  const assign = (who: Member, id: string, membershipId: string | null) =>
    call('POST', `/v1/conversations/${id}/assign`, who.token, { membershipId });
  const setStatus = (who: Member, id: string, status: string) =>
    call('PATCH', `/v1/conversations/${id}`, who.token, { status });
  const assigneeOf = async (id: string) =>
    (
      await q<{ assignee_membership_id: string | null }>(
        `SELECT assignee_membership_id FROM conversations WHERE id = $1`,
        [id],
      )
    )[0]!.assignee_membership_id;
  const systemEvents = async (id: string) =>
    (
      await q<{ content: Record<string, unknown>; sender_membership_id: string | null }>(
        `SELECT content, sender_membership_id FROM messages
         WHERE conversation_id = $1 AND sender_type = 'system' ORDER BY sent_at`,
        [id],
      )
    ).map((r) => r.content);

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
    // This suite adds more teammates than the beta plan's 5 seats (M1-31).
    await overrideLimit(t, workspaceId, 'members', 50);
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) }, '');
    const members = (await call('GET', '/v1/members', token)).json<{
      members: { id: string }[];
    }>().members;
    owner = { token, membershipId: members[0]!.id };
    admin = await invite('admin', 'Admin Ade');
    asha = await invite('agent', 'Agent Asha');
    ravi = await invite('agent', 'Agent Ravi');
    channel = await seedChannel(t.db.adminUrl, workspaceId, 'Boutique');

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

  describe('AC: agents can only assign to themselves', () => {
    it('an agent takes an unassigned conversation, and can unassign themselves', async () => {
      const id = await newConversation();
      const taken = await assign(asha, id, asha.membershipId);
      expect(taken.statusCode, taken.body).toBe(200);
      expect(conversationListItemSchema.parse(taken.json()).assignee).toEqual({
        membershipId: asha.membershipId,
        name: 'Agent Asha',
      });
      const released = await assign(asha, id, null);
      expect(released.statusCode, released.body).toBe(200);
      expect(released.json<ConversationListItem>().assignee).toBeNull();
      expect(await systemEvents(id)).toEqual([
        { type: 'system', event: 'assigned', actorName: 'Agent Asha', assigneeName: 'Agent Asha' },
        {
          type: 'system',
          event: 'unassigned',
          actorName: 'Agent Asha',
          assigneeName: 'Agent Asha',
        },
      ]);
    });

    it('an agent assigning someone else gets 403 and nothing changes', async () => {
      const id = await newConversation();
      const res = await assign(asha, id, ravi.membershipId);
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('FORBIDDEN');
      expect(await assigneeOf(id)).toBeNull();
      expect(await systemEvents(id)).toEqual([]);
    });

    it("an agent cannot unassign a teammate's conversation, nor see it", async () => {
      const id = await newConversation(ravi.membershipId);
      // Without "see all" it is not visible to Asha at all.
      expect((await assign(asha, id, null)).statusCode).toBe(404);
      await q(`UPDATE tenants SET agents_see_all_conversations = true WHERE id = $1`, [
        workspaceId,
      ]);
      try {
        const res = await assign(asha, id, null);
        expect(res.statusCode).toBe(403);
        expect(await assigneeOf(id)).toBe(ravi.membershipId);
        // Taking it over is assigning to herself, which agents may do.
        expect((await assign(asha, id, asha.membershipId)).statusCode).toBe(200);
        expect(await assigneeOf(id)).toBe(asha.membershipId);
      } finally {
        await q(`UPDATE tenants SET agents_see_all_conversations = false WHERE id = $1`, [
          workspaceId,
        ]);
      }
    });

    it('owners and admins assign anyone and unassign anyone', async () => {
      const id = await newConversation();
      expect((await assign(admin, id, ravi.membershipId)).statusCode).toBe(200);
      expect(await assigneeOf(id)).toBe(ravi.membershipId);
      expect((await assign(owner, id, asha.membershipId)).statusCode).toBe(200);
      expect((await assign(owner, id, null)).statusCode).toBe(200);
      expect(await assigneeOf(id)).toBeNull();
    });

    it('refuses an unknown member, a member of another workspace, and a viewer with 422', async () => {
      const id = await newConversation();
      // An owner of another workspace.
      const otherEmail = `${randomUUID()}@example.com`;
      await call(
        'POST',
        '/v1/auth/signup',
        null,
        {
          name: 'Other',
          email: otherEmail,
          password: PASSWORD,
          workspaceName: 'Other',
          acceptedTerms: true,
        },
        '',
      );
      const [other] = await q<{ id: string }>(
        `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
        [otherEmail],
      );
      for (const membershipId of [randomUUID(), other!.id]) {
        const res = await assign(owner, id, membershipId);
        expect(res.statusCode).toBe(422);
        expect(
          res.json<{ error: { details: { fields: Record<string, string> } } }>().error.details
            .fields,
        ).toEqual({ membershipId: 'Choose an active member of this workspace.' });
      }
      const viewer = await invite('agent', 'Viewer Vik');
      await q(`UPDATE memberships SET role = 'viewer' WHERE id = $1`, [viewer.membershipId]);
      expect((await assign(owner, id, viewer.membershipId)).statusCode).toBe(422);
      expect(await assigneeOf(id)).toBeNull();
    });

    it('assigning the current assignee again changes nothing', async () => {
      const id = await newConversation(asha.membershipId);
      expect((await assign(owner, id, asha.membershipId)).statusCode).toBe(200);
      expect(await systemEvents(id)).toEqual([]);
    });

    it('rejects a malformed body with 422', async () => {
      const id = await newConversation();
      for (const body of [{}, { membershipId: 'nope' }, { membershipId: null, extra: 1 }]) {
        expect(
          (await call('POST', `/v1/conversations/${id}/assign`, owner.token, body)).statusCode,
        ).toBe(422);
      }
    });
  });

  it('AC: assigning someone else writes a system event, notifies them and tells the old audience', async () => {
    const id = await newConversation();
    const res = await assign(admin, id, asha.membershipId);
    expect(res.statusCode, res.body).toBe(200);
    const thread = (
      await call('GET', `/v1/conversations/${id}/messages`, owner.token)
    ).json<MessageListResponse>();
    expect(thread.data[0]).toMatchObject({
      senderType: 'system',
      status: null,
      content: {
        type: 'system',
        event: 'assigned',
        actorName: 'Admin Ade',
        assigneeName: 'Agent Asha',
      },
    });
    const [notification] = await q<{ type: string; data: Record<string, unknown> }>(
      `SELECT type, data FROM notifications WHERE membership_id = $1 AND data->>'conversationId' = $2`,
      [asha.membershipId, id],
    );
    expect(notification).toEqual({
      type: 'assigned',
      data: {
        conversationId: id,
        actorMembershipId: admin.membershipId,
        actorName: 'Admin Ade',
        contactName: expect.any(String),
      },
    });
    await expect
      .poll(() => published.filter((e) => e.conversationId === id))
      .toEqual([
        {
          type: 'conversation.changed',
          tenantId: workspaceId,
          conversationId: id,
          previousAssigneeMembershipId: null,
        },
        {
          type: 'notification.created',
          tenantId: workspaceId,
          conversationId: id,
          membershipId: asha.membershipId,
          notificationId: expect.any(String),
          notificationType: 'assigned',
        },
      ]);
    // The preview and the unread count do not move for a system event.
    const [row] = await q<{ last_message_preview: string; unread_count: number }>(
      `SELECT last_message_preview, unread_count FROM conversations WHERE id = $1`,
      [id],
    );
    expect(row).toEqual({ last_message_preview: 'Is the indigo kurta in stock?', unread_count: 1 });
  });

  it('taking a conversation yourself notifies no one', async () => {
    const id = await newConversation();
    expect((await assign(asha, id, asha.membershipId)).statusCode).toBe(200);
    expect(await q(`SELECT 1 FROM notifications WHERE data->>'conversationId' = $1`, [id])).toEqual(
      [],
    );
  });

  describe('resolve and reopen', () => {
    it('an agent resolves and reopens a conversation; each writes a system event', async () => {
      const id = await newConversation(asha.membershipId);
      const resolved = await setStatus(asha, id, 'resolved');
      expect(resolved.statusCode, resolved.body).toBe(200);
      expect(resolved.json<ConversationListItem>()).toMatchObject({
        status: 'resolved',
        assignee: { membershipId: asha.membershipId },
      });
      const [row] = await q<{ resolved_at: Date | null }>(
        `SELECT resolved_at FROM conversations WHERE id = $1`,
        [id],
      );
      expect(row!.resolved_at).not.toBeNull();
      // It moves to the Resolved view.
      const views = (await call('GET', '/v1/conversations?view=resolved', asha.token)).json<{
        data: { id: string }[];
      }>();
      expect(views.data.map((c) => c.id)).toContain(id);

      const reopened = await setStatus(asha, id, 'open');
      expect(reopened.json<ConversationListItem>().status).toBe('open');
      expect((await systemEvents(id)).map((e) => e.event)).toEqual(['resolved', 'reopened']);
      expect(published.filter((e) => e.conversationId === id)).toEqual([
        { type: 'conversation.changed', tenantId: workspaceId, conversationId: id },
        { type: 'conversation.changed', tenantId: workspaceId, conversationId: id },
      ]);
    });

    it('resolving twice changes nothing the second time', async () => {
      const id = await newConversation();
      await setStatus(owner, id, 'resolved');
      expect((await setStatus(owner, id, 'resolved')).statusCode).toBe(200);
      expect((await systemEvents(id)).map((e) => e.event)).toEqual(['resolved']);
    });

    it('reopening answers 409 when the customer already has another open conversation', async () => {
      const first = await seedConversation(t.db.adminUrl, workspaceId, {
        channelId: channel,
        texts: ['Old question'],
      });
      await setStatus(owner, first.conversationId, 'resolved');
      // Data from before M1-23: a second conversation was started for the same customer.
      const secondId = randomUUID();
      await q(
        `INSERT INTO conversations (id, tenant_id, channel_id, contact_id) VALUES ($1, $2, $3, $4)`,
        [secondId, workspaceId, channel, first.contactId],
      );
      const res = await setStatus(owner, first.conversationId, 'open');
      expect(res.statusCode).toBe(409);
      expect(res.json<{ error: { code: string; message: string } }>().error).toMatchObject({
        code: 'CONFLICT',
        message:
          'This customer already has an open conversation on this channel. Open that one instead.',
      });
    });

    it('rejects statuses MVP 1 does not offer, and needs inbox.resolve', async () => {
      const id = await newConversation();
      for (const status of ['pending', 'snoozed', 'closed']) {
        expect((await setStatus(owner, id, status)).statusCode).toBe(422);
      }
      const viewer = await invite('agent', 'Viewer Val');
      await q(`UPDATE memberships SET role = 'viewer' WHERE id = $1`, [viewer.membershipId]);
      expect((await setStatus(viewer, id, 'resolved')).statusCode).toBe(403);
      expect((await assign(viewer, id, viewer.membershipId)).statusCode).toBe(403);
    });

    it('answers 404 for a conversation the agent may not see', async () => {
      const id = await newConversation(ravi.membershipId);
      expect((await setStatus(asha, id, 'resolved')).statusCode).toBe(404);
    });
  });

  it('removing a member unassigns their conversations', async () => {
    const leaver = await invite('agent', 'Agent Leo');
    const id = await newConversation(leaver.membershipId);
    expect(
      (await call('DELETE', `/v1/members/${leaver.membershipId}`, owner.token)).statusCode,
    ).toBe(204);
    expect(await assigneeOf(id)).toBeNull();
  });

  it('lists members with their availability for the assign menu', async () => {
    await call('PATCH', '/v1/members/me', asha.token, { availability: 'away' });
    const members = (await call('GET', '/v1/members', asha.token)).json<{
      members: { id: string; availability: string }[];
    }>().members;
    expect(members.find((m) => m.id === asha.membershipId)!.availability).toBe('away');
    expect(members.every((m) => ['online', 'away', 'offline'].includes(m.availability))).toBe(true);
  });

  it('the workspace setting "assign on reply" defaults on and Owners can turn it off', async () => {
    const ws = await call('GET', '/v1/workspace', owner.token);
    expect(ws.json<{ assignOnReply: boolean }>().assignOnReply).toBe(true);
    const off = await call('PATCH', '/v1/workspace', owner.token, { assignOnReply: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json<{ assignOnReply: boolean }>().assignOnReply).toBe(false);
    expect(
      (await call('PATCH', '/v1/workspace', asha.token, { assignOnReply: true })).statusCode,
    ).toBe(403);
    await call('PATCH', '/v1/workspace', owner.token, { assignOnReply: true });
  });
});
