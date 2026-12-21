import { randomUUID } from 'node:crypto';
import {
  NOTIFICATION_PAGE_SIZE,
  notificationListSchema,
  notificationPreferencesResponseSchema,
  type NotificationsPushJob,
} from '@setubandh/shared';
import { adminQuery, generateVapidKeys } from '@setubandh/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUSH_QUEUE_TOKEN, type PushQueue } from '../src/modules/notifications';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedChannel, seedConversation } from './support/inbox';

// M1-29: the notification centre, per-member preferences and queuing browser pushes.
const PASSWORD = 'correct horse battery staple';

class CapturingPushQueue implements PushQueue {
  readonly jobs: NotificationsPushJob[] = [];
  enqueue(job: NotificationsPushJob): Promise<void> {
    this.jobs.push(job);
    return Promise.resolve();
  }
}

interface Member {
  token: string;
  membershipId: string;
}

describe('notifications: centre, preferences and push (M1-29)', () => {
  let t: AuthTestApp;
  const queue = new CapturingPushQueue();
  const vapid = generateVapidKeys();
  let workspaceId: string;
  let channel: string;
  let owner: Member;
  let asha: Member;

  const ip = () => `10.87.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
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
        'user-agent': 'TestBrowser/1.0',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(workspace ? { 'x-workspace-id': workspace } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { email, password: PASSWORD }, '')).json<{
      accessToken: string;
    }>().accessToken;
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);
  const newConversation = async () =>
    (
      await seedConversation(t.db.adminUrl, workspaceId, {
        channelId: channel,
        texts: ['Is the indigo kurta in stock?'],
      })
    ).conversationId;
  const assign = (who: Member, id: string, membershipId: string | null) =>
    call('POST', `/v1/conversations/${id}/assign`, who.token, { membershipId });
  const setPref = (who: Member, event: string, channelName: string, enabled: boolean) =>
    call('PUT', '/v1/me/notification-preferences', who.token, {
      event,
      channel: channelName,
      enabled,
    });
  const rowsFor = (membershipId: string, type: string) =>
    q<{ id: string; data: Record<string, unknown> }>(
      `SELECT id, data FROM notifications WHERE membership_id = $1 AND type = $2`,
      [membershipId, type],
    );

  beforeAll(async () => {
    t = await bootAuthApi({
      env: { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey },
      override: (b) => b.overrideProvider(PUSH_QUEUE_TOKEN).useValue(queue),
    });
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
    owner = {
      token,
      membershipId: (await call('GET', '/v1/members', token)).json<{ members: { id: string }[] }>()
        .members[0]!.id,
    };
    const agentEmail = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', owner.token, { email: agentEmail, role: 'agent' });
    await call(
      'POST',
      '/v1/auth/accept-invite',
      null,
      { token: t.outbox.tokenFor(agentEmail), name: 'Agent Asha', password: PASSWORD },
      '',
    );
    const agentToken = await login(agentEmail);
    asha = {
      token: agentToken,
      membershipId: (await call('GET', '/v1/members', agentToken))
        .json<{ members: { id: string; email: string }[] }>()
        .members.find((m) => m.email === agentEmail)!.id,
    };
    channel = await seedChannel(t.db.adminUrl, workspaceId, 'Boutique');
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  describe('preferences', () => {
    it('gives an Agent the plan defaults, without channel problems, and the push key', async () => {
      const res = await call('GET', '/v1/me/notification-preferences', asha.token);
      expect(res.statusCode, res.body).toBe(200);
      const body = notificationPreferencesResponseSchema.parse(res.json());
      expect(body.push.publicKey).toBe(vapid.publicKey);
      expect(body.preferences).toEqual([
        { event: 'new_conversation', channels: { inApp: false, sound: false, push: false } },
        { event: 'assigned_message', channels: { inApp: true, sound: true, push: true } },
        { event: 'assigned', channels: { inApp: true, push: true } },
        { event: 'mention', channels: { inApp: true, push: true } },
      ]);
      const ownerPrefs = notificationPreferencesResponseSchema.parse(
        (await call('GET', '/v1/me/notification-preferences', owner.token)).json(),
      );
      expect(ownerPrefs.preferences.map((p) => p.event)).toContain('channel_needs_attention');
      expect(ownerPrefs.preferences[0]).toEqual({
        event: 'new_conversation',
        channels: { inApp: true, sound: true, push: false },
      });
    });

    it('AC: turning one channel off changes only that switch, and only for that member', async () => {
      const res = await setPref(asha, 'mention', 'push', false);
      expect(res.statusCode, res.body).toBe(200);
      const mention = notificationPreferencesResponseSchema
        .parse(res.json())
        .preferences.find((p) => p.event === 'mention');
      expect(mention?.channels).toEqual({ inApp: true, push: false });
      // A second switch on the same event keeps the first.
      await setPref(asha, 'mention', 'inApp', true);
      const again = notificationPreferencesResponseSchema.parse(
        (await call('GET', '/v1/me/notification-preferences', asha.token)).json(),
      );
      expect(again.preferences.find((p) => p.event === 'mention')?.channels).toEqual({
        inApp: true,
        push: false,
      });
      const ownerMention = notificationPreferencesResponseSchema
        .parse((await call('GET', '/v1/me/notification-preferences', owner.token)).json())
        .preferences.find((p) => p.event === 'mention');
      expect(ownerMention?.channels).toEqual({ inApp: true, push: true });
      await setPref(asha, 'mention', 'push', true);
    });

    it('refuses a channel the event does not have, and unknown events, with 422', async () => {
      expect((await setPref(asha, 'mention', 'email', true)).statusCode).toBe(422);
      expect((await setPref(asha, 'payday', 'push', true)).statusCode).toBe(422);
      expect(
        (
          await call('PUT', '/v1/me/notification-preferences', asha.token, {
            event: 'mention',
            channel: 'push',
          })
        ).statusCode,
      ).toBe(422);
    });

    it('keeps each workspace its own switches', async () => {
      const created = await call(
        'POST',
        '/v1/workspaces',
        owner.token,
        { name: 'Second shop' },
        '',
      );
      expect(created.statusCode, created.body).toBe(201);
      const second = created.json<{ id: string }>().id;
      await setPref(owner, 'assigned', 'inApp', false);
      const there = notificationPreferencesResponseSchema.parse(
        (
          await call('GET', '/v1/me/notification-preferences', owner.token, undefined, second)
        ).json(),
      );
      expect(there.preferences.find((p) => p.event === 'assigned')?.channels.inApp).toBe(true);
      await setPref(owner, 'assigned', 'inApp', true);
    });
  });

  describe('assignment and mentions follow the switches', () => {
    it('AC: assigning a conversation queues a browser push for the assignee at once', async () => {
      const conversationId = await newConversation();
      const before = queue.jobs.length;
      const res = await assign(owner, conversationId, asha.membershipId);
      expect(res.statusCode, res.body).toBe(200);
      const jobs = queue.jobs.slice(before);
      expect(jobs).toEqual([
        {
          tenantId: workspaceId,
          membershipId: asha.membershipId,
          notificationType: 'assigned',
          payload: {
            title: 'Assigned to you',
            body: expect.stringContaining('Owner assigned you'),
            tag: `conversation-${conversationId}`,
            url: `/inbox/${conversationId}?workspace=${workspaceId}`,
          },
        },
      ]);
      expect(JSON.stringify(jobs)).not.toContain('indigo kurta');
      expect(
        (await rowsFor(asha.membershipId, 'assigned')).filter(
          (r) => r.data.conversationId === conversationId,
        ),
      ).toHaveLength(1);
    });

    it('AC: with push off for assignments the row is still written, and no push goes', async () => {
      await setPref(asha, 'assigned', 'push', false);
      const conversationId = await newConversation();
      const before = queue.jobs.length;
      expect((await assign(owner, conversationId, asha.membershipId)).statusCode).toBe(200);
      expect(queue.jobs.length).toBe(before);
      expect(
        (await rowsFor(asha.membershipId, 'assigned')).filter(
          (r) => r.data.conversationId === conversationId,
        ),
      ).toHaveLength(1);
      await setPref(asha, 'assigned', 'push', true);
    });

    it('AC: with in-app off the push still goes, and no row is written', async () => {
      await setPref(asha, 'assigned', 'inApp', false);
      const conversationId = await newConversation();
      const before = queue.jobs.length;
      expect((await assign(owner, conversationId, asha.membershipId)).statusCode).toBe(200);
      expect(queue.jobs.slice(before).map((j) => j.membershipId)).toEqual([asha.membershipId]);
      expect(
        (await rowsFor(asha.membershipId, 'assigned')).filter(
          (r) => r.data.conversationId === conversationId,
        ),
      ).toEqual([]);
      await setPref(asha, 'assigned', 'inApp', true);
    });

    it('does not notify or push when you assign yourself', async () => {
      const conversationId = await newConversation();
      const before = queue.jobs.length;
      expect((await assign(asha, conversationId, asha.membershipId)).statusCode).toBe(200);
      expect(queue.jobs.length).toBe(before);
    });

    it('pushes a mention, and stops only the push when its push switch is off', async () => {
      const conversationId = await newConversation();
      const note = (body: string) =>
        call('POST', `/v1/conversations/${conversationId}/notes`, owner.token, {
          body,
          mentions: [asha.membershipId],
        });
      let before = queue.jobs.length;
      expect((await note('@Agent Asha check the size chart')).statusCode).toBe(201);
      const [job] = queue.jobs.slice(before);
      expect(job?.notificationType).toBe('mention');
      expect(job?.payload.body).toBe('Owner mentioned you in a note');
      expect(JSON.stringify(job)).not.toContain('size chart');

      await setPref(asha, 'mention', 'push', false);
      before = queue.jobs.length;
      const rowsBefore = (await rowsFor(asha.membershipId, 'mention')).length;
      expect((await note('@Agent Asha again')).statusCode).toBe(201);
      expect(queue.jobs.length).toBe(before);
      expect((await rowsFor(asha.membershipId, 'mention')).length).toBe(rowsBefore + 1);
      await setPref(asha, 'mention', 'push', true);
    });
  });

  describe('the notification centre', () => {
    const list = (who: Member, cursor?: string) =>
      call('GET', `/v1/notifications${cursor ? `?cursor=${cursor}` : ''}`, who.token);

    it('lists your own notifications newest first with the unread count, in pages', async () => {
      await q(`DELETE FROM notifications WHERE tenant_id = $1`, [workspaceId]);
      for (let i = 0; i < NOTIFICATION_PAGE_SIZE + 3; i += 1) {
        await q(
          `INSERT INTO notifications (id, tenant_id, membership_id, type, data, created_at)
           VALUES ($1, $2, $3, 'mention', $4, now() - make_interval(mins => $5))`,
          [
            randomUUID(),
            workspaceId,
            asha.membershipId,
            JSON.stringify({ authorName: `Author ${i}`, noteId: randomUUID() }),
            i,
          ],
        );
      }
      // Someone else's notification never shows.
      await q(
        `INSERT INTO notifications (id, tenant_id, membership_id, type, data) VALUES ($1, $2, $3, 'mention', '{}')`,
        [randomUUID(), workspaceId, owner.membershipId],
      );
      const first = notificationListSchema.parse((await list(asha)).json());
      expect(first.unreadCount).toBe(NOTIFICATION_PAGE_SIZE + 3);
      expect(first.items).toHaveLength(NOTIFICATION_PAGE_SIZE);
      expect(first.items[0]!.data).toEqual({ authorName: 'Author 0' }); // unknown keys dropped
      expect(first.nextCursor).not.toBeNull();
      const second = notificationListSchema.parse((await list(asha, first.nextCursor!)).json());
      expect(second.items.map((i) => i.data.authorName)).toEqual([
        `Author ${NOTIFICATION_PAGE_SIZE}`,
        `Author ${NOTIFICATION_PAGE_SIZE + 1}`,
        `Author ${NOTIFICATION_PAGE_SIZE + 2}`,
      ]);
      expect(second.nextCursor).toBeNull();
      expect((await list(asha, 'not-a-cursor')).statusCode).toBe(422);
    });

    it('marks chosen ones read, ignores ids that are not yours, then marks all read', async () => {
      const page = notificationListSchema.parse((await list(asha)).json());
      const [ownerRow] = await rowsFor(owner.membershipId, 'mention');
      const res = await call('POST', '/v1/notifications/read', asha.token, {
        ids: [page.items[0]!.id, page.items[1]!.id, ownerRow!.id],
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ unreadCount: NOTIFICATION_PAGE_SIZE + 1 });
      const [stillUnread] = await q<{ read_at: Date | null }>(
        `SELECT read_at FROM notifications WHERE id = $1`,
        [ownerRow!.id],
      );
      expect(stillUnread!.read_at).toBeNull();
      const after = notificationListSchema.parse((await list(asha)).json());
      expect(after.items[0]!.readAt).not.toBeNull();
      expect(
        (await call('POST', '/v1/notifications/read', asha.token, { all: true })).json(),
      ).toEqual({ unreadCount: 0 });
      expect(
        (await call('POST', '/v1/notifications/read', asha.token, { ids: [] })).statusCode,
      ).toBe(422);
    });

    it('needs a workspace and a signed-in member', async () => {
      expect((await call('GET', '/v1/notifications', null)).statusCode).toBe(401);
      expect((await call('GET', '/v1/notifications', asha.token, undefined, '')).statusCode).toBe(
        400,
      );
    });
  });

  describe('push subscriptions', () => {
    const subscription = (endpoint: string) => ({
      endpoint,
      expirationTime: null,
      keys: {
        p256dh:
          'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    });
    const ownerOf = async (endpoint: string) =>
      (
        await q<{ user_id: string; user_agent: string | null }>(
          `SELECT ps.user_id, ps.user_agent FROM push_subscriptions ps WHERE endpoint = $1`,
          [endpoint],
        )
      )[0];
    const userOf = async (member: Member) =>
      (
        await q<{ user_id: string }>(`SELECT user_id FROM memberships WHERE id = $1`, [
          member.membershipId,
        ])
      )[0]!.user_id;

    it('saves a subscription, moves it to whoever signs in on that browser, and removes only your own', async () => {
      const endpoint = `https://push.example.test/${randomUUID()}`;
      const saved = await call(
        'POST',
        '/v1/me/push-subscriptions',
        asha.token,
        subscription(endpoint),
        '',
      );
      expect(saved.statusCode, saved.body).toBe(204);
      expect(await ownerOf(endpoint)).toEqual({
        user_id: await userOf(asha),
        user_agent: 'TestBrowser/1.0',
      });
      await call('POST', '/v1/me/push-subscriptions', owner.token, subscription(endpoint), '');
      expect((await ownerOf(endpoint))?.user_id).toBe(await userOf(owner));
      // Asha cannot remove the owner's subscription.
      expect(
        (await call('DELETE', '/v1/me/push-subscriptions', asha.token, { endpoint }, ''))
          .statusCode,
      ).toBe(204);
      expect(await ownerOf(endpoint)).toBeDefined();
      await call('DELETE', '/v1/me/push-subscriptions', owner.token, { endpoint }, '');
      expect(await ownerOf(endpoint)).toBeUndefined();
    });

    it('refuses a plain-http endpoint or missing keys with 422', async () => {
      expect(
        (
          await call(
            'POST',
            '/v1/me/push-subscriptions',
            asha.token,
            subscription('http://push.example.test/x'),
            '',
          )
        ).statusCode,
      ).toBe(422);
      expect(
        (
          await call(
            'POST',
            '/v1/me/push-subscriptions',
            asha.token,
            { endpoint: 'https://push.example.test/x' },
            '',
          )
        ).statusCode,
      ).toBe(422);
    });
  });
});
