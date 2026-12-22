import { randomUUID } from 'node:crypto';
import { homeSummarySchema, type HomeSummary } from '@setubandh/shared';
import { adminQuery } from '@setubandh/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedChannel, seedConversation, seedMessage } from './support/inbox';

// M1-28: GET /v1/home/summary, the Home screen.
const PASSWORD = 'correct horse battery staple';
const MIN = 60_000;

interface Member {
  token: string;
  membershipId: string;
}

describe('home: the summary (M1-28)', () => {
  let t: AuthTestApp;
  let workspaceId: string;
  let ownerEmail: string;
  let owner: Member;

  const ip = () => `10.88.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST',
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
  const q = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    adminQuery<T>(t.db.adminUrl, text, params);
  const summary = async (who: Member): Promise<HomeSummary> => {
    const res = await call('GET', '/v1/home/summary', who.token);
    expect(res.statusCode).toBe(200);
    return homeSummarySchema.parse(res.json());
  };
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

  beforeAll(async () => {
    t = await bootAuthApi();
    ownerEmail = `${randomUUID()}@example.com`;
    await call(
      'POST',
      '/v1/auth/signup',
      null,
      {
        name: 'Owner',
        email: ownerEmail,
        password: PASSWORD,
        workspaceName: 'Shop',
        acceptedTerms: true,
      },
      '',
    );
    const token = await login(ownerEmail);
    workspaceId = (await call('GET', '/v1/workspaces', token, undefined, '')).json<{
      workspaces: { id: string }[];
    }>().workspaces[0]!.id;
    const members = (await call('GET', '/v1/members', token)).json<{
      members: { id: string }[];
    }>().members;
    owner = { token, membershipId: members[0]!.id };
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it('AC: checklist items tick themselves as the actions happen', async () => {
    const fresh = await summary(owner);
    expect(fresh).toEqual({
      metrics: null,
      waiting: { total: 0, items: [] },
      checklist: {
        emailVerified: false,
        whatsappConnected: false,
        metaConnected: false,
        teammateInvited: false,
        firstReplySent: false,
      },
    });

    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(ownerEmail) }, '');
    expect((await summary(owner)).checklist?.emailVerified).toBe(true);

    const whatsapp = await seedChannel(t.db.adminUrl, workspaceId, 'Shop WhatsApp');
    expect((await summary(owner)).checklist?.whatsappConnected).toBe(true);
    // A disconnected channel no longer counts.
    await q(`UPDATE channels SET status = 'disconnected' WHERE id = $1`, [whatsapp]);
    expect((await summary(owner)).checklist?.whatsappConnected).toBe(false);
    await q(`UPDATE channels SET status = 'connected' WHERE id = $1`, [whatsapp]);

    const page = await seedChannel(t.db.adminUrl, workspaceId, 'Shop Page');
    await q(`UPDATE channels SET type = 'messenger' WHERE id = $1`, [page]);
    expect((await summary(owner)).checklist?.metaConnected).toBe(true);

    const asha = await invite('Agent Asha');
    expect((await summary(owner)).checklist?.teammateInvited).toBe(true);

    const { conversationId } = await seedConversation(t.db.adminUrl, workspaceId, {
      channelId: whatsapp,
      texts: ['Hello?'],
    });
    // A reply sent outside Orbit does not tick "your first reply from Orbit".
    await seedMessage(t.db.adminUrl, workspaceId, {
      conversationId,
      channelId: whatsapp,
      direction: 'out',
      senderType: 'outside',
      content: { type: 'text', text: 'From the phone' },
    });
    expect((await summary(owner)).checklist?.firstReplySent).toBe(false);
    await seedMessage(t.db.adminUrl, workspaceId, {
      conversationId,
      channelId: whatsapp,
      direction: 'out',
      content: { type: 'text', text: 'Hi from Orbit' },
    });
    expect((await summary(owner)).checklist).toEqual({
      emailVerified: true,
      whatsappConnected: true,
      metaConnected: true,
      teammateInvited: true,
      firstReplySent: true,
    });

    // The setup is for those who can do it: an Agent gets no checklist.
    expect((await summary(asha)).checklist).toBeNull();
  });

  it('the waiting list: open conversations whose last message is the customer’s, oldest wait first, visible ones only', async () => {
    const channelId = await seedChannel(t.db.adminUrl, workspaceId, 'Waiting WhatsApp');
    const ravi = await invite('Agent Ravi');
    const asha = await invite('Agent Asha 2');
    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * MIN);
    const conv = async (
      name: string,
      firstMinutesAgo: number,
      more: Array<{ minutesAgo: number; out?: 'agent' | 'outside' | 'system'; failed?: boolean }>,
      opts: { status?: 'open' | 'resolved'; assignee?: string; windowEnd?: Date | null } = {},
    ) => {
      const { conversationId } = await seedConversation(t.db.adminUrl, workspaceId, {
        channelId,
        contactName: name,
        texts: ['First'],
        lastActivityAt: at(firstMinutesAgo),
        status: opts.status,
        assigneeMembershipId: opts.assignee ?? null,
        windowExpiresAt: opts.windowEnd,
      });
      for (const m of more) {
        await seedMessage(t.db.adminUrl, workspaceId, {
          conversationId,
          channelId,
          direction: m.out ? 'out' : 'in',
          senderType: m.out ?? 'contact',
          status: m.failed ? 'failed' : undefined,
          content: { type: 'text', text: 'More' },
          sentAt: at(m.minutesAgo),
        });
      }
      return conversationId;
    };
    const windowEnd = at(80 - 24 * 60);
    const unanswered = await conv('Unanswered', 90, [{ minutesAgo: 80 }], { windowEnd });
    const askedAgain = await conv(
      'Asked again',
      120,
      [{ minutesAgo: 100, out: 'agent' }, { minutesAgo: 20 }, { minutesAgo: 10 }],
      { windowEnd: null },
    );
    await conv('Answered outside', 30, [{ minutesAgo: 25, out: 'outside' }]);
    const failedReply = await conv('Reply failed', 40, [
      { minutesAgo: 35, out: 'agent', failed: true },
    ]);
    await conv('Resolved', 70, [], { status: 'resolved' });
    const systemOnly = await conv('System event only', 50, [{ minutesAgo: 45, out: 'system' }]);
    const ravis = await conv('Ravi’s customer', 200, [], { assignee: ravi.membershipId });

    const mine = (await summary(owner)).waiting;
    // The earlier test left one answered conversation; it is not waiting.
    expect(mine.items.map((w) => w.conversationId)).toEqual([
      ravis,
      unanswered,
      systemOnly,
      failedReply,
      askedAgain,
    ]);
    expect(mine.total).toBe(5);
    const byId = new Map(mine.items.map((w) => [w.conversationId, w]));
    // Waiting since the first message after the last answer.
    expect(byId.get(askedAgain)!.waitingSince).toBe(at(20).toISOString());
    expect(byId.get(unanswered)!.waitingSince).toBe(at(90).toISOString());
    expect(byId.get(unanswered)).toMatchObject({
      contactName: 'Unanswered',
      channelType: 'whatsapp',
    });
    // Redesign phase 7: the row draws its reply window, so it needs the exact end (or null).
    expect(byId.get(unanswered)!.windowExpiresAt).toBe(windowEnd.toISOString());
    expect(byId.get(askedAgain)!.windowExpiresAt).toBeNull();

    // An Agent sees their own and unassigned conversations, not a teammate's.
    const theirs = (await summary(asha)).waiting;
    expect(theirs.items.map((w) => w.conversationId)).not.toContain(ravis);
    expect(theirs.total).toBe(4);
  });

  it('returns the latest rollup, the same numbers for every member', async () => {
    await q(
      `INSERT INTO home_metrics (tenant_id, open_count, unassigned_count, new_today,
         median_first_reply_seconds, first_reply_sample, day, computed_at)
       VALUES ($1, 7, 3, 2, 540, 4, '2026-12-20', '2026-12-20T10:05:00Z')
       ON CONFLICT (tenant_id) DO UPDATE SET open_count = 7`,
      [workspaceId],
    );
    const { metrics } = await summary(owner);
    expect(metrics).toEqual({
      openCount: 7,
      unassignedCount: 3,
      newToday: 2,
      medianFirstReplySeconds: 540,
      firstReplySample: 4,
      computedAt: '2026-12-20T10:05:00.000Z',
    });
  });

  it('needs a signed-in member of the workspace', async () => {
    expect((await call('GET', '/v1/home/summary', null)).statusCode).toBe(401);
    expect(
      (await call('GET', '/v1/home/summary', owner.token, undefined, randomUUID())).statusCode,
    ).toBe(403);
  });
});
