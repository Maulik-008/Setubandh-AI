import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  describeFacebookConnectError,
  exchangeCode,
  exchangeLongLivedUserToken,
  GraphClient,
  listManagedPages,
  sealPageCredentials,
  subscribePage,
  type FacebookConnectStep,
} from '@setubandh/channels';
import {
  AppError,
  z,
  type ChannelResponse,
  type FacebookConfigResponse,
  type FacebookConnectRequest,
  type FacebookPagesResponse,
  type MetaAssetState,
} from '@setubandh/shared';
import { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { createSecretBox, type SecretBox } from '../../core/crypto';
import { ENV, type AppEnv } from '../../core/env';
import { VALKEY } from '../../core/valkey';
import { AuditService } from '../audit';
import { EntitlementsService } from '../billing';
import { ChannelsRepository, metaLimitMessage, type NewMetaChannel } from './channels.repository';
import { GRAPH_CLIENT, toChannelResponse } from './channels.service';

/** How long the picker may stay open between listing Pages and connecting them. */
export const FACEBOOK_SESSION_TTL_SECONDS = 15 * 60;
const SESSION_EXPIRED = 'This sign-in has expired. Connect again.';
const sessionKey = (id: string) => `fbconnect:${id}`;

/** What the server keeps between the two requests; sealed before it reaches Valkey. */
const sessionSchema = z.object({
  tenantId: z.string(),
  userId: z.string(),
  pages: z.array(
    z.object({
      pageId: z.string(),
      name: z.string(),
      token: z.string(),
      instagram: z.object({ accountId: z.string(), username: z.string().nullable() }).nullable(),
    }),
  ),
});
type ConnectSession = z.infer<typeof sessionSchema>;

/**
 * Connect Facebook Pages and their Instagram accounts (M1-24; requirements §10.3, FR-CH-02/03).
 * Step one lists the Pages and keeps the tokens server side; step two subscribes the chosen
 * Pages and stores the channels in one transaction. Logs name the step and Meta's error code
 * only, never a code or token (rule 7).
 */
@Injectable()
export class FacebookConnectService {
  private readonly logger = new Logger(FacebookConnectService.name);
  private readonly box: SecretBox;

  constructor(
    private readonly repo: ChannelsRepository,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(ENV) private readonly env: AppEnv,
  ) {
    this.box = createSecretBox(env.ENCRYPTION_KEY);
  }

  config(): FacebookConfigResponse {
    return {
      appId: this.env.META_APP_ID,
      configId: this.env.META_FBL_CONFIG_ID,
      graphVersion: this.env.META_GRAPH_VERSION,
      sdkUrl: this.env.META_SDK_URL,
    };
  }

  async listPages(tenantId: string, userId: string, code: string): Promise<FacebookPagesResponse> {
    const credentials = { appId: this.env.META_APP_ID, appSecret: this.env.META_APP_SECRET };
    const { accessToken: shortLived } = await this.step('exchange', () =>
      exchangeCode(this.graph, { ...credentials, code }),
    );
    const { accessToken: userToken } = await this.step('extend', () =>
      exchangeLongLivedUserToken(this.graph, { ...credentials, token: shortLived }),
    );
    const managed = await this.step('pages', () => listManagedPages(this.graph, userToken));
    // A Page without a token cannot be messaged by us; it is not offered.
    const pages = managed.flatMap((p) => (p.accessToken ? [{ ...p, token: p.accessToken }] : []));

    const pageIds = pages.map((p) => p.pageId);
    const igIds = pages.flatMap((p) => (p.instagram ? [p.instagram.accountId] : []));
    const [pageOwners, igOwners, pageRevivable, igRevivable] = await Promise.all([
      this.repo.routeOwners(tenantId, userId, 'fb_page', pageIds),
      this.repo.routeOwners(tenantId, userId, 'ig_account', igIds),
      this.repo.revivable(tenantId, userId, 'messenger', pageIds),
      this.repo.revivable(tenantId, userId, 'instagram', igIds),
    ]);

    const sessionId = randomBytes(16).toString('base64url');
    const session: ConnectSession = {
      tenantId,
      userId,
      pages: pages.map((p) => ({
        pageId: p.pageId,
        name: p.name,
        token: p.token,
        instagram: p.instagram,
      })),
    };
    await this.valkey.set(
      sessionKey(sessionId),
      this.box.seal(JSON.stringify(session)),
      'EX',
      FACEBOOK_SESSION_TTL_SECONDS,
    );
    this.logger.log({ pages: pages.length }, 'Facebook Pages listed');

    return {
      sessionId,
      pages: pages.map((p) => ({
        pageId: p.pageId,
        name: p.name,
        state: stateOf(pageOwners.get(p.pageId), pageRevivable.has(p.pageId)),
        instagram: p.instagram
          ? {
              accountId: p.instagram.accountId,
              username: p.instagram.username,
              state: stateOf(
                igOwners.get(p.instagram.accountId),
                igRevivable.has(p.instagram.accountId),
              ),
            }
          : null,
      })),
    };
  }

  async connect(
    tenantId: string,
    userId: string,
    input: FacebookConnectRequest,
    ip?: string,
  ): Promise<ChannelResponse[]> {
    const session = await this.readSession(input.sessionId, tenantId, userId);
    const pageIds = [...new Set(input.pageIds)];
    const igIds = [...new Set(input.instagramAccountIds)];
    const pages = pageIds.map((id) => session.pages.find((p) => p.pageId === id));
    const igPages = igIds.map((id) => session.pages.find((p) => p.instagram?.accountId === id));
    if (pages.some((p) => !p) || igPages.some((p) => !p)) {
      throw new AppError('VALIDATION_FAILED', {
        details: { fields: { pageIds: 'Choose Pages from the list Facebook returned.' } },
      });
    }

    // Reconnect (M1-26): assets whose channel here needs attention or was disconnected are
    // revived in place, so their conversations stay attached.
    const [pageRevivable, igRevivable] = await Promise.all([
      this.repo.revivable(tenantId, userId, 'messenger', pageIds),
      this.repo.revivable(tenantId, userId, 'instagram', igIds),
    ]);

    // Cheap checks first, so a refused connect makes no Meta call at all. A channel that needs
    // attention already counts towards the limit; a disconnected one counts again when revived.
    const [counts, limits] = await Promise.all([
      this.repo.activeCounts(tenantId, userId),
      this.entitlements.limits(tenantId),
    ]);
    for (const [type, ids, revivable] of [
      ['messenger', pageIds, pageRevivable],
      ['instagram', igIds, igRevivable],
    ] as const) {
      const adding = ids.filter((id) => revivable.get(id)?.status !== 'needs_attention').length;
      if (adding > 0 && counts[type] + adding > limits[type]) {
        throw new AppError('PLAN_LIMIT_REACHED', {
          message: metaLimitMessage(type, limits[type]),
        });
      }
    }
    const [pageOwners, igOwners] = await Promise.all([
      this.repo.routeOwners(tenantId, userId, 'fb_page', pageIds),
      this.repo.routeOwners(tenantId, userId, 'ig_account', igIds),
    ]);
    // Taken: routed by another workspace, or live here (a channel that needs attention still
    // routes its asset, and may be reconnected).
    const taken = (owners: Map<string, 'here' | 'elsewhere'>, revivable: Map<string, unknown>) =>
      [...owners].some(([id, owner]) => owner === 'elsewhere' || !revivable.has(id));
    if (taken(pageOwners, pageRevivable)) {
      throw new AppError('CONFLICT', { message: 'This Page is already connected to a workspace.' });
    }
    if (taken(igOwners, igRevivable)) {
      throw new AppError('CONFLICT', {
        message: 'This Instagram account is already connected to a workspace.',
      });
    }

    // Meta: subscribe each distinct Page once (an Instagram account receives through its Page).
    const toSubscribe = new Map<string, string>();
    for (const p of [...pages, ...igPages]) toSubscribe.set(p!.pageId, p!.token);
    for (const [pageId, token] of toSubscribe) {
      await this.step('subscribe', () => subscribePage(this.graph, token, pageId));
    }

    const all: NewMetaChannel[] = [
      ...pages.map((p) => ({
        id: pageRevivable.get(p!.pageId)?.id ?? uuidv7(),
        type: 'messenger' as const,
        name: p!.name,
        externalId: p!.pageId,
        meta: { pageId: p!.pageId },
        credentialsEnc: sealPageCredentials(this.box, { pageAccessToken: p!.token }),
      })),
      ...igPages.map((p) => ({
        id: igRevivable.get(p!.instagram!.accountId)?.id ?? uuidv7(),
        type: 'instagram' as const,
        name: p!.instagram!.username ? `@${p!.instagram!.username}` : p!.name,
        externalId: p!.instagram!.accountId,
        meta: { pageId: p!.pageId, username: p!.instagram!.username },
        credentialsEnc: sealPageCredentials(this.box, { pageAccessToken: p!.token }),
      })),
    ];
    const isRevived = (c: NewMetaChannel) =>
      (c.type === 'messenger' ? pageRevivable : igRevivable).get(c.externalId)?.id === c.id;
    const revived = new Set(all.filter(isRevived).map((c) => c.id));
    const rows = await this.repo.createMetaChannels(
      tenantId,
      userId,
      all.filter((c) => !revived.has(c.id)),
      limits,
      all.filter((c) => revived.has(c.id)),
    );
    await this.valkey.del(sessionKey(input.sessionId));

    for (const row of rows) {
      await this.audit.record({
        tenantId,
        actor: { type: 'user', id: userId },
        action: revived.has(row.id) ? 'channel.reconnected' : 'channel.connected',
        target: { type: 'channel', id: row.id },
        metadata: { type: row.type, externalId: row.externalId },
        ip,
      });
    }
    this.logger.log({ channels: rows.map((r) => r.id) }, 'Facebook and Instagram connected');
    return rows.map(toChannelResponse);
  }

  private async readSession(
    sessionId: string,
    tenantId: string,
    userId: string,
  ): Promise<ConnectSession> {
    const expired = () =>
      new AppError('VALIDATION_FAILED', { details: { fields: { sessionId: SESSION_EXPIRED } } });
    const sealed = await this.valkey.get(sessionKey(sessionId));
    if (!sealed) throw expired();
    let session: ConnectSession;
    try {
      session = sessionSchema.parse(JSON.parse(this.box.open(sealed)) as unknown);
    } catch {
      throw expired();
    }
    // A session belongs to the person and workspace that listed the Pages.
    if (session.tenantId !== tenantId || session.userId !== userId) throw expired();
    return session;
  }

  /** Run one Meta step; any failure becomes 502 CHANNEL_CONNECT_FAILED in plain language. */
  private async step<T>(step: FacebookConnectStep, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const { message, metaCode, fbtraceId } = describeFacebookConnectError(step, error);
      this.logger.warn({ step, metaCode, fbtraceId }, 'Facebook connect step failed');
      throw new AppError('CHANNEL_CONNECT_FAILED', {
        message,
        details: {
          step,
          ...(metaCode === undefined ? {} : { metaCode }),
          ...(fbtraceId ? { fbtraceId } : {}),
        },
      });
    }
  }
}

function stateOf(owner: 'here' | 'elsewhere' | undefined, revivable: boolean): MetaAssetState {
  if (owner === 'elsewhere') return 'connected_elsewhere';
  if (revivable) return 'reconnect';
  if (owner === 'here') return 'connected_here';
  return 'available';
}
