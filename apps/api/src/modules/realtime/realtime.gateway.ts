import { createAdapter } from '@socket.io/redis-streams-adapter';
import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  APP_EVENTS_CHANNEL,
  appEventSchema,
  conversationRoomSchema,
  REALTIME_NAMESPACE,
  workspaceJoinSchema,
  type AppEvent,
  type ClientToServerEvents,
  type RealtimeAck,
  type ServerToClientEvents,
} from '@setubandh/shared';
import { Redis } from 'ioredis';
import type { Server as HttpServer } from 'node:http';
import { Server, type Namespace, type Socket } from 'socket.io';
import { CLOCK, type Clock } from '../../core/clock';
import { ENV, type AppEnv } from '../../core/env';
import { TokenService } from '../auth';
import { canSeeConversation, InboxAccessService } from '../inbox';
import { MembershipService, type WorkspaceContext } from '../tenancy';
import { conversationAudience, rooms } from './rooms';

interface SocketData {
  userId: string;
  workspace: WorkspaceContext | null;
  /** The member's display name in the active workspace, for presence (M1-23). */
  name: string | null;
}
type RtSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;
type RtNamespace = Namespace<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

/**
 * Socket.IO gateway on namespace `/rt` (M1-19; requirements §12.4), attached to the API's HTTP
 * server. Connecting needs a valid access token; the socket is closed when the token expires,
 * so the client reconnects with a fresh one and membership is checked again.
 *
 * Domain events arrive on the Valkey channel `app-events` (published by the worker). Every API
 * instance receives each one and emits it to its own sockets only (`local`), so clients never get
 * duplicates; the Redis Streams adapter carries emits that start inside the API across instances.
 * Payloads carry ids only (rule 7); logs carry ids and counts.
 */
@Injectable()
export class RealtimeGateway
  implements OnApplicationBootstrap, BeforeApplicationShutdown, OnApplicationShutdown
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private io: Server | undefined;
  private nsp: RtNamespace | undefined;
  private adapterClient: Redis | undefined;
  private subscriber: Redis | undefined;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly tokens: TokenService,
    private readonly memberships: MembershipService,
    private readonly inbox: InboxAccessService,
    @Inject(ENV) private readonly env: AppEnv,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    const httpServer = this.adapterHost.httpAdapter.getHttpServer() as HttpServer;
    this.adapterClient = new Redis(this.env.REDIS_URL, {
      connectionName: 'setubandh-api-rt-adapter',
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    this.adapterClient.on('error', (error: Error) =>
      this.logger.warn({ err: error.message }, 'Realtime adapter connection error'),
    );
    // Socket.IO is attached once Valkey answers: events arrive through it, and the adapter
    // library leaves commands queued while offline without a catch. Until then clients get a 404
    // and retry with backoff. ioredis keeps reconnecting after a failed first attempt.
    this.adapterClient.once('ready', () => this.attach(httpServer));
    this.adapterClient.connect().catch(() => undefined);

    this.subscriber = new Redis(this.env.REDIS_URL, {
      connectionName: 'setubandh-api-rt-events',
      maxRetriesPerRequest: null,
    });
    this.subscriber.on('message', (_channel: string, raw: string) => void this.onAppEvent(raw));
    this.subscriber.on('error', (error: Error) =>
      this.logger.warn({ err: error.message }, 'Realtime events connection error'),
    );
    // Not awaited: the API serves HTTP while Valkey is down; ioredis subscribes once it connects
    // (and again after every reconnect).
    this.subscriber
      .subscribe(APP_EVENTS_CHANNEL)
      .catch((error: unknown) =>
        this.logger.warn({ err: (error as Error).message }, 'Could not subscribe to app events'),
      );
  }

  private attach(httpServer: HttpServer): void {
    if (this.io || !this.adapterClient) return;
    this.io = new Server(httpServer, {
      cors: { origin: this.env.APP_URL },
      serveClient: false,
      adapter: createAdapter(this.adapterClient),
    });
    this.nsp = this.io.of(REALTIME_NAMESPACE) as RtNamespace;
    this.nsp.use((socket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        () => next(new Error('UNAUTHENTICATED')),
      );
    });
    this.nsp.on('connection', (socket) => this.onConnection(socket));
  }

  /** Socket.IO is attached and accepting connections. */
  isAttached(): boolean {
    return this.io !== undefined;
  }

  /**
   * Runs before Nest closes the HTTP server, which waits for every open connection: with a browser
   * still connected it would wait until the forced exit. Clients see "transport close" and
   * reconnect by themselves, to the next release.
   */
  beforeApplicationShutdown(): void {
    this.io?.engine.close();
  }

  async onApplicationShutdown(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.io ? void this.io.close(() => resolve()) : resolve(),
    );
    this.subscriber?.disconnect();
    this.adapterClient?.disconnect();
  }

  private async authenticate(socket: RtSocket): Promise<void> {
    const token: unknown = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    const claims = typeof token === 'string' ? await this.tokens.verifyAccess(token) : null;
    if (!claims) throw new Error('UNAUTHENTICATED');
    socket.data = { userId: claims.sub, workspace: null, name: null };
    const msLeft = claims.exp * 1000 - this.clock.now().getTime();
    const timer = setTimeout(() => socket.disconnect(true), Math.max(msLeft, 0));
    timer.unref();
    socket.on('disconnect', () => clearTimeout(timer));
  }

  private onConnection(socket: RtSocket): void {
    void socket.join(rooms.user(socket.data.userId));

    socket.on('workspace:join', (body, ack) => {
      void this.joinWorkspace(socket, body).then(reply(ack), failed(ack, this.logger));
    });
    socket.on('conversation.open', (body, ack) => {
      void this.openConversation(socket, body).then(reply(ack), failed(ack, this.logger));
    });
    socket.on('conversation.close', (body, ack) => {
      const parsed = conversationRoomSchema.safeParse(body);
      if (parsed.success) {
        void Promise.resolve(socket.leave(rooms.conversation(parsed.data.conversationId))).then(
          () => this.publishViewers(socket.data.workspace?.tenantId, parsed.data.conversationId),
        );
      }
      reply(ack)(parsed.success ? { ok: true } : { ok: false, code: 'VALIDATION_FAILED' });
    });
    // FR-INBOX-19: relayed to the others in the room only; never stored, never logged.
    socket.on('conversation.typing', (body) => {
      const parsed = conversationRoomSchema.safeParse(body);
      const ws = socket.data.workspace;
      if (!parsed.success || !ws || !socket.data.name) return;
      const room = rooms.conversation(parsed.data.conversationId);
      if (!socket.rooms.has(room)) return; // only from an open, visible thread
      socket.to(room).emit('presence.typing', {
        workspaceId: ws.tenantId,
        conversationId: parsed.data.conversationId,
        membershipId: ws.membershipId,
        name: socket.data.name,
      });
    });
    // The rooms are gone by 'disconnect'; remember which threads to update.
    socket.on('disconnecting', () => {
      const ws = socket.data.workspace;
      const open = [...socket.rooms].flatMap((r) => (r.startsWith('conversation:') ? [r] : []));
      if (!ws || open.length === 0) return;
      socket.once('disconnect', () => {
        for (const room of open)
          void this.publishViewers(ws.tenantId, room.slice('conversation:'.length));
      });
    });
  }

  /**
   * Sends everyone in the thread the members who have it open, one entry per member (FR-INBOX-19).
   * `fetchSockets` asks every API instance through the adapter.
   */
  private async publishViewers(tenantId: string | undefined, conversationId: string) {
    const nsp = this.nsp;
    if (!nsp || !tenantId) return;
    try {
      const room = rooms.conversation(conversationId);
      const sockets = await nsp.in(room).fetchSockets();
      const viewers = new Map<string, string>();
      for (const s of sockets) {
        const w = s.data.workspace;
        if (w?.tenantId === tenantId && s.data.name) viewers.set(w.membershipId, s.data.name);
      }
      nsp.to(room).emit('presence.viewers', {
        workspaceId: tenantId,
        conversationId,
        viewers: [...viewers].map(([membershipId, name]) => ({ membershipId, name })),
      });
    } catch (error) {
      this.logger.warn({ err: (error as Error).message }, 'Could not update presence');
    }
  }

  /** Leaves the previous workspace's rooms, checks membership, joins rooms by visibility. */
  private async joinWorkspace(socket: RtSocket, body: unknown): Promise<RealtimeAck> {
    const parsed = workspaceJoinSchema.safeParse(body);
    if (!parsed.success) return { ok: false, code: 'VALIDATION_FAILED' };
    for (const room of socket.rooms) {
      if (room !== socket.id && room !== rooms.user(socket.data.userId)) void socket.leave(room);
    }
    socket.data.workspace = null;
    socket.data.name = null;
    const ws = await this.memberships.context(socket.data.userId, parsed.data.workspaceId);
    if (!ws) return { ok: false, code: 'WORKSPACE_NOT_MEMBER' };
    socket.data.workspace = ws;
    socket.data.name =
      (await this.memberships.names(ws.tenantId, [ws.membershipId])).get(ws.membershipId) ?? null;
    const joined = [rooms.tenant(ws.tenantId), rooms.member(ws.membershipId)];
    if (ws.permissions.includes('inbox.view_all')) joined.push(rooms.inboxAll(ws.tenantId));
    else if (ws.permissions.includes('inbox.view_unassigned'))
      joined.push(rooms.inboxUnassigned(ws.tenantId));
    await socket.join(joined);
    return { ok: true };
  }

  private async openConversation(socket: RtSocket, body: unknown): Promise<RealtimeAck> {
    const parsed = conversationRoomSchema.safeParse(body);
    if (!parsed.success) return { ok: false, code: 'VALIDATION_FAILED' };
    const ws = socket.data.workspace;
    if (!ws) return { ok: false, code: 'WORKSPACE_REQUIRED' };
    // Not visible and not in this workspace answer the same, so ids cannot be probed.
    if (!(await this.inbox.canSee(ws, parsed.data.conversationId)))
      return { ok: false, code: 'NOT_FOUND' };
    await socket.join(rooms.conversation(parsed.data.conversationId));
    await this.publishViewers(ws.tenantId, parsed.data.conversationId);
    return { ok: true };
  }

  private async onAppEvent(raw: string): Promise<void> {
    let event: AppEvent;
    try {
      event = appEventSchema.parse(JSON.parse(raw));
    } catch {
      this.logger.warn('Ignored a malformed app event');
      return;
    }
    try {
      await this.relay(event);
    } catch (error) {
      this.logger.warn(
        { type: event.type, tenantId: event.tenantId, err: (error as Error).message },
        'Could not deliver an app event',
      );
    }
  }

  /** Sends the event to every socket that may see its conversation, once each. */
  private async relay(event: AppEvent) {
    const nsp = this.nsp;
    if (!nsp) return;
    if (event.type === 'notification.created') {
      // For one member only: every socket of that membership joined its member room.
      nsp.local.to(rooms.member(event.membershipId)).emit('notification.created', {
        workspaceId: event.tenantId,
        notificationId: event.notificationId,
        type: event.notificationType,
        conversationId: event.conversationId,
      });
      return;
    }
    if (event.type === 'channel.health') {
      // M1-26: every member sees the channel list, so the whole workspace hears it.
      nsp.local.to(rooms.tenant(event.tenantId)).emit('channel.health', {
        workspaceId: event.tenantId,
        channelId: event.channelId,
        status: event.status,
      });
      return;
    }
    const conversation = await this.inbox.conversation(event.tenantId, event.conversationId);
    if (!conversation) return;
    const audience = conversationAudience(
      event.tenantId,
      event.conversationId,
      conversation.assigneeMembershipId,
    );
    const reassigned =
      event.type === 'conversation.changed' && event.previousAssigneeMembershipId !== undefined;
    if (reassigned) {
      // M1-23: the old audience hears about it too, so the row leaves their list at once.
      audience.push(
        ...conversationAudience(
          event.tenantId,
          event.conversationId,
          event.previousAssigneeMembershipId ?? null,
        ),
      );
    }
    const target = nsp.local.to([...new Set(audience)]);
    if (event.type === 'message.status') {
      // Only the ticks moved: the list row is unchanged.
      target.emit('message.status', {
        workspaceId: event.tenantId,
        conversationId: event.conversationId,
        messageId: event.messageId,
        status: event.status,
      });
      return;
    }
    if (event.type === 'note.created') {
      // Notes do not change the list row.
      target.emit('note.created', {
        workspaceId: event.tenantId,
        conversationId: event.conversationId,
        noteId: event.noteId,
      });
      return;
    }
    if (event.type === 'message.received' || event.type === 'message.created') {
      target.emit('message.created', {
        workspaceId: event.tenantId,
        conversationId: event.conversationId,
        messageId: event.messageId,
      });
    }
    target.emit('conversation.updated', {
      workspaceId: event.tenantId,
      conversationId: event.conversationId,
    });
    if (reassigned) await this.evict(event.tenantId, event.conversationId, conversation);
  }

  /**
   * After a reassignment, sockets on this instance that can no longer see the conversation leave
   * its room (no more thread events or presence), and the others get the new viewer list.
   */
  private async evict(
    tenantId: string,
    conversationId: string,
    conversation: { assigneeMembershipId: string | null },
  ) {
    const nsp = this.nsp;
    if (!nsp) return;
    const room = rooms.conversation(conversationId);
    let removed = 0;
    for (const socket of await nsp.local.in(room).fetchSockets()) {
      const ws = socket.data.workspace;
      if (!ws || ws.tenantId !== tenantId || !canSeeConversation(ws, conversation)) {
        socket.leave(room);
        removed += 1;
      }
    }
    if (removed > 0) await this.publishViewers(tenantId, conversationId);
  }

  /** For tests and health: sockets connected to this instance. */
  localSocketCount(): number {
    return this.nsp?.sockets.size ?? 0;
  }
}

const reply =
  (ack: unknown) =>
  (result: RealtimeAck): void => {
    if (typeof ack === 'function') (ack as (r: RealtimeAck) => void)(result);
  };

const failed =
  (ack: unknown, logger: Logger) =>
  (error: unknown): void => {
    logger.warn({ err: (error as Error).message }, 'Realtime request failed');
    reply(ack)({ ok: false, code: 'INTERNAL' });
  };
