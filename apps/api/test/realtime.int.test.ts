import { randomUUID } from 'node:crypto';
import {
  APP_EVENTS_CHANNEL,
  REALTIME_NAMESPACE,
  type ClientToServerEvents,
  type RealtimeAck,
  type ServerToClientEvents,
} from '@setubandh/shared';
import { Redis } from 'ioredis';
import { io, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { RealtimeGateway } from '../src/modules/realtime';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';
import { seedAttachment } from './support/inbox';

// M1-19: the Socket.IO gateway pushes inbox events to every browser that may see them.
const PASSWORD = 'correct horse battery staple';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
type Received = { event: keyof ServerToClientEvents; conversationId: string; status?: string };

describe('realtime gateway (M1-19)', () => {
  let t: AuthTestApp;
  let baseUrl: string;
  let publisher: Redis;
  let ownerToken: string;
  let agentToken: string;
  let workspaceId: string;
  let ownerMembershipId: string;
  const clients: Client[] = [];

  const ip = () => `10.82.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (method: 'GET' | 'POST', url: string, token: string | null, payload?: object) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(token ? { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId } : {}),
      },
    });
  const login = async (email: string) =>
    (await call('POST', '/v1/auth/login', null, { email, password: PASSWORD })).json<{
      accessToken: string;
    }>().accessToken;

  /** Connects a client to /rt; resolves once connected, rejects with the connect error. */
  const connect = (token: string | undefined): Promise<Client> => {
    const socket: Client = io(`${baseUrl}${REALTIME_NAMESPACE}`, {
      auth: token === undefined ? {} : { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    clients.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (error) => reject(error));
    });
  };
  const joinWorkspace = (socket: Client, id = workspaceId) =>
    socket.timeout(5000).emitWithAck('workspace:join', { workspaceId: id });
  const record = (socket: Client): Received[] => {
    const seen: Received[] = [];
    socket.on('message.created', (e) =>
      seen.push({ event: 'message.created', conversationId: e.conversationId }),
    );
    socket.on('conversation.updated', (e) =>
      seen.push({ event: 'conversation.updated', conversationId: e.conversationId }),
    );
    socket.on('message.status', (e) =>
      seen.push({ event: 'message.status', conversationId: e.conversationId, status: e.status }),
    );
    return seen;
  };
  const publishReceived = (conversationId: string, messageId: string) =>
    publisher.publish(
      APP_EVENTS_CHANNEL,
      JSON.stringify({
        type: 'message.received',
        tenantId: workspaceId,
        conversationId,
        messageId,
      }),
    );
  const waitFor = async (check: () => boolean, ms = 2000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`Timed out after ${ms} ms`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  beforeAll(async () => {
    t = await bootAuthApi();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const address = t.app.getHttpServer().address();
    if (!address || typeof address === 'string') throw new Error('No port');
    baseUrl = `http://127.0.0.1:${address.port}`;
    // Socket.IO is attached once the gateway's Valkey connection is ready.
    const gateway = t.app.get(RealtimeGateway);
    await waitFor(() => gateway.isAttached(), 10_000);
    publisher = new Redis(inject('valkeyUrl'), { maxRetriesPerRequest: null });

    const email = `${randomUUID()}@example.com`;
    await call('POST', '/v1/auth/signup', null, {
      name: 'Owner',
      email,
      password: PASSWORD,
      workspaceName: 'Shop',
      acceptedTerms: true,
    });
    ownerToken = await login(email);
    workspaceId = (
      await t.app.inject({
        method: 'GET',
        url: '/v1/workspaces',
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json<{ workspaces: { id: string }[] }>().workspaces[0]!.id;
    await call('POST', '/v1/auth/verify-email', null, { token: t.outbox.tokenFor(email) });
    const agentEmail = `${randomUUID()}@example.com`;
    await call('POST', '/v1/invitations', ownerToken, { email: agentEmail, role: 'agent' });
    await call('POST', '/v1/auth/accept-invite', null, {
      token: t.outbox.tokenFor(agentEmail),
      name: 'Agent',
      password: PASSWORD,
    });
    agentToken = await login(agentEmail);
    const members = (await call('GET', '/v1/members', ownerToken)).json<{
      members: { id: string; email: string }[];
    }>().members;
    ownerMembershipId = members.find((m) => m.email === email)!.id;
  }, 120_000);

  afterEach(() => {
    for (const socket of clients.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    publisher?.disconnect();
    await t?.close();
  });

  it('refuses a connection without a valid access token', async () => {
    await expect(connect(undefined)).rejects.toThrow('UNAUTHENTICATED');
    await expect(connect('not-a-token')).rejects.toThrow('UNAUTHENTICATED');
  });

  it('refuses to join a workspace the user is not a member of', async () => {
    const socket = await connect(ownerToken);
    expect(await joinWorkspace(socket, randomUUID())).toEqual({
      ok: false,
      code: 'WORKSPACE_NOT_MEMBER',
    });
    expect(await joinWorkspace(socket, 'nope')).toEqual({ ok: false, code: 'VALIDATION_FAILED' });
  });

  it('AC: a second browser sees a new message within 2 seconds', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const [first, second] = await Promise.all([connect(ownerToken), connect(ownerToken)]);
    expect(await joinWorkspace(first)).toEqual({ ok: true });
    expect(await joinWorkspace(second)).toEqual({ ok: true });
    const seenFirst = record(first);
    const seenSecond = record(second);

    const started = Date.now();
    await publishReceived(seeded.conversationId, seeded.messageId);
    await waitFor(() => seenFirst.length >= 2 && seenSecond.length >= 2, 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    for (const seen of [seenFirst, seenSecond]) {
      // Exactly one of each, though the conversation matches several rooms the socket is in.
      expect(seen).toEqual([
        { event: 'message.created', conversationId: seeded.conversationId },
        { event: 'conversation.updated', conversationId: seeded.conversationId },
      ]);
    }
  });

  it('AC: an agent without "see all" gets no events for conversations assigned to others', async () => {
    const assigned = await seedAttachment(t.db.adminUrl, workspaceId, {
      assigneeMembershipId: ownerMembershipId,
    });
    const unassigned = await seedAttachment(t.db.adminUrl, workspaceId);
    const agent = await connect(agentToken);
    const owner = await connect(ownerToken);
    expect(await joinWorkspace(agent)).toEqual({ ok: true });
    expect(await joinWorkspace(owner)).toEqual({ ok: true });
    const seenAgent = record(agent);
    const seenOwner = record(owner);

    await publishReceived(assigned.conversationId, assigned.messageId);
    await publishReceived(unassigned.conversationId, unassigned.messageId);
    await waitFor(() => seenOwner.length >= 4 && seenAgent.length >= 2);
    // Give a stray event for the assigned conversation time to arrive.
    await new Promise((r) => setTimeout(r, 300));
    expect(seenAgent.map((s) => s.conversationId)).toEqual([
      unassigned.conversationId,
      unassigned.conversationId,
    ]);
    expect(new Set(seenOwner.map((s) => s.conversationId))).toEqual(
      new Set([assigned.conversationId, unassigned.conversationId]),
    );
  });

  it('lets a client open only conversations it may see', async () => {
    const assigned = await seedAttachment(t.db.adminUrl, workspaceId, {
      assigneeMembershipId: ownerMembershipId,
    });
    const agent = await connect(agentToken);
    const open = (conversationId: string): Promise<RealtimeAck> =>
      agent.timeout(5000).emitWithAck('conversation.open', { conversationId });
    expect(await open(assigned.conversationId)).toEqual({ ok: false, code: 'WORKSPACE_REQUIRED' });
    await joinWorkspace(agent);
    expect(await open(assigned.conversationId)).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await open(randomUUID())).toEqual({ ok: false, code: 'NOT_FOUND' });

    const unassigned = await seedAttachment(t.db.adminUrl, workspaceId);
    expect(await open(unassigned.conversationId)).toEqual({ ok: true });
  });

  it('relays conversation.changed (e.g. read) as conversation.updated only', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const owner = await connect(ownerToken);
    await joinWorkspace(owner);
    const seen = record(owner);
    await publisher.publish(
      APP_EVENTS_CHANNEL,
      JSON.stringify({
        type: 'conversation.changed',
        tenantId: workspaceId,
        conversationId: seeded.conversationId,
      }),
    );
    await waitFor(() => seen.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toEqual([
      { event: 'conversation.updated', conversationId: seeded.conversationId },
    ]);
  });

  it('relays message.status (M1-21) with the new status, and nothing else', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const owner = await connect(ownerToken);
    await joinWorkspace(owner);
    const seen = record(owner);
    await publisher.publish(
      APP_EVENTS_CHANNEL,
      JSON.stringify({
        type: 'message.status',
        tenantId: workspaceId,
        conversationId: seeded.conversationId,
        messageId: seeded.messageId,
        status: 'delivered',
      }),
    );
    await waitFor(() => seen.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toEqual([
      { event: 'message.status', conversationId: seeded.conversationId, status: 'delivered' },
    ]);
  });

  it('relays note.created (M1-21) to the conversation audience, without a list update', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const owner = await connect(ownerToken);
    await joinWorkspace(owner);
    const notes: string[] = [];
    owner.on('note.created', (e) => notes.push(e.noteId));
    const seen = record(owner);
    const noteId = randomUUID();
    await publisher.publish(
      APP_EVENTS_CHANNEL,
      JSON.stringify({
        type: 'note.created',
        tenantId: workspaceId,
        conversationId: seeded.conversationId,
        noteId,
      }),
    );
    await waitFor(() => notes.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(notes).toEqual([noteId]);
    expect(seen).toEqual([]);
  });

  it('AC: relays notification.created (a mention) to that member only', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const owner = await connect(ownerToken);
    const agent = await connect(agentToken);
    await joinWorkspace(owner);
    await joinWorkspace(agent);
    const toOwner: unknown[] = [];
    const toAgent: unknown[] = [];
    owner.on('notification.created', (e) => toOwner.push(e));
    agent.on('notification.created', (e) => toAgent.push(e));
    const notificationId = randomUUID();
    await publisher.publish(
      APP_EVENTS_CHANNEL,
      JSON.stringify({
        type: 'notification.created',
        tenantId: workspaceId,
        conversationId: seeded.conversationId,
        membershipId: ownerMembershipId,
        notificationId,
        notificationType: 'mention',
      }),
    );
    await waitFor(() => toOwner.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(toOwner).toEqual([
      {
        workspaceId,
        notificationId,
        type: 'mention',
        conversationId: seeded.conversationId,
      },
    ]);
    expect(toAgent).toEqual([]);
  });

  it('ignores malformed events and keeps delivering', async () => {
    const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
    const owner = await connect(ownerToken);
    await joinWorkspace(owner);
    const seen = record(owner);
    await publisher.publish(APP_EVENTS_CHANNEL, 'not json');
    await publisher.publish(APP_EVENTS_CHANNEL, JSON.stringify({ type: 'message.received' }));
    await publishReceived(seeded.conversationId, seeded.messageId);
    await waitFor(() => seen.length >= 2);
    expect(seen[0]).toEqual({ event: 'message.created', conversationId: seeded.conversationId });
  });

  describe('presence and reassignment (M1-23)', () => {
    type Viewers = { membershipId: string; name: string }[];
    const open = (socket: Client, conversationId: string) =>
      socket.timeout(5000).emitWithAck('conversation.open', { conversationId });
    const viewersOf = (socket: Client) => {
      const lists: { conversationId: string; viewers: Viewers }[] = [];
      socket.on('presence.viewers', (e) =>
        lists.push({ conversationId: e.conversationId, viewers: e.viewers }),
      );
      return lists;
    };
    const names = (viewers: Viewers | undefined) => (viewers ?? []).map((v) => v.name).sort();

    it('AC: two people in the same conversation see each other viewing and typing', async () => {
      const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
      const owner = await connect(ownerToken);
      const agent = await connect(agentToken);
      await joinWorkspace(owner);
      await joinWorkspace(agent);
      const ownerLists = viewersOf(owner);
      const agentLists = viewersOf(agent);
      const typingSeenByOwner: string[] = [];
      const typingSeenByAgent: string[] = [];
      owner.on('presence.typing', (e) => typingSeenByOwner.push(e.name));
      agent.on('presence.typing', (e) => typingSeenByAgent.push(e.name));

      expect(await open(owner, seeded.conversationId)).toEqual({ ok: true });
      expect(await open(agent, seeded.conversationId)).toEqual({ ok: true });
      await waitFor(() => names(ownerLists.at(-1)?.viewers).length === 2);
      expect(names(ownerLists.at(-1)!.viewers)).toEqual(['Agent', 'Owner']);
      await waitFor(() => names(agentLists.at(-1)?.viewers).length === 2);

      agent.emit('conversation.typing', { conversationId: seeded.conversationId });
      await waitFor(() => typingSeenByOwner.length === 1);
      expect(typingSeenByOwner).toEqual(['Agent']);
      await new Promise((r) => setTimeout(r, 200));
      expect(typingSeenByAgent).toEqual([]); // never echoed to the typist

      agent.disconnect();
      await waitFor(() => names(ownerLists.at(-1)?.viewers).join() === 'Owner');
    });

    it('counts a member with two tabs once, and updates when a thread is closed', async () => {
      const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
      const tab1 = await connect(ownerToken);
      const tab2 = await connect(ownerToken);
      const agent = await connect(agentToken);
      for (const s of [tab1, tab2, agent]) await joinWorkspace(s);
      const agentLists = viewersOf(agent);
      await open(agent, seeded.conversationId);
      await open(tab1, seeded.conversationId);
      await open(tab2, seeded.conversationId);
      await waitFor(() => agentLists.length >= 3);
      expect(names(agentLists.at(-1)!.viewers)).toEqual(['Agent', 'Owner']);
      await tab1.timeout(5000).emitWithAck('conversation.close', {
        conversationId: seeded.conversationId,
      });
      await tab2.timeout(5000).emitWithAck('conversation.close', {
        conversationId: seeded.conversationId,
      });
      await waitFor(() => names(agentLists.at(-1)?.viewers).join() === 'Agent');
    });

    it('relays typing only from a socket that has the thread open', async () => {
      const seeded = await seedAttachment(t.db.adminUrl, workspaceId, {
        assigneeMembershipId: ownerMembershipId,
      });
      const owner = await connect(ownerToken);
      const agent = await connect(agentToken);
      await joinWorkspace(owner);
      await joinWorkspace(agent);
      await open(owner, seeded.conversationId);
      const typing: string[] = [];
      owner.on('presence.typing', (e) => typing.push(e.name));
      // The agent cannot see it (assigned to the owner), so it is not in the room.
      agent.emit('conversation.typing', { conversationId: seeded.conversationId });
      agent.emit('conversation.typing', { conversationId: 'not-a-uuid' });
      await new Promise((r) => setTimeout(r, 300));
      expect(typing).toEqual([]);
    });

    it('AC: reassigning tells the old audience and removes sockets that can no longer see it', async () => {
      const seeded = await seedAttachment(t.db.adminUrl, workspaceId);
      const owner = await connect(ownerToken);
      const agent = await connect(agentToken);
      await joinWorkspace(owner);
      await joinWorkspace(agent);
      expect(await open(agent, seeded.conversationId)).toEqual({ ok: true });
      const seenAgent = record(agent);

      const res = await call(
        'POST',
        `/v1/conversations/${seeded.conversationId}/assign`,
        ownerToken,
        {
          membershipId: ownerMembershipId,
        },
      );
      expect(res.statusCode, res.body).toBe(200);
      // The agent's list (the Unassigned room) hears that it changed, so the row goes away.
      await waitFor(() => seenAgent.some((e) => e.event === 'conversation.updated'));

      // Then the agent is out of the thread's room: no more events for it.
      const before = seenAgent.length;
      await publishReceived(seeded.conversationId, seeded.messageId);
      await new Promise((r) => setTimeout(r, 400));
      expect(seenAgent.length).toBe(before);
    });
  });

  // Last: it closes the API. A deploy sends SIGTERM while agents have the inbox open.
  it('stops within seconds while browsers are connected, and tells them', async () => {
    const socket = await connect(ownerToken);
    await joinWorkspace(socket);
    const dropped = new Promise<string>((resolve) => socket.once('disconnect', resolve));
    const started = Date.now();
    await t.app.close();
    expect(Date.now() - started).toBeLessThan(3_000);
    // Anything but "io server disconnect", which the client does not reconnect from by itself.
    expect(await dropped).toMatch(/^transport/);
  }, 40_000);
});
