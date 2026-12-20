import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  describeConnectError,
  exchangeCode,
  getPhoneNumberDetails,
  GraphClient,
  listMessageTemplates,
  registerPhoneNumber,
  sealWhatsappCredentials,
  subscribeApp,
  type ConnectStep,
} from '@setubandh/channels';
import {
  AppError,
  BETA_CHANNEL_LIMITS,
  type ChannelResponse,
  type EmbeddedSignupRequest,
  type WhatsappConfigResponse,
} from '@setubandh/shared';
import type { InstagramChannelMeta, WhatsappChannelMeta } from '@setubandh/db';
import { uuidv7 } from 'uuidv7';
import { createSecretBox, type SecretBox } from '../../core/crypto';
import { ENV, type AppEnv } from '../../core/env';
import { AuditService } from '../audit';
import {
  ChannelsRepository,
  NUMBER_TAKEN_MESSAGE,
  whatsappLimitMessage,
  type ChannelRow,
} from './channels.repository';

export const GRAPH_CLIENT = Symbol('GRAPH_CLIENT');

/** The response allowlist (M1-16 spec): no credentials, no raw Meta data. */
export function toChannelResponse(c: ChannelRow): ChannelResponse {
  const wa = c.type === 'whatsapp' ? (c.externalMeta as WhatsappChannelMeta) : null;
  const ig = c.type === 'instagram' ? (c.externalMeta as InstagramChannelMeta) : null;
  return {
    id: c.id,
    type: c.type,
    name: c.name,
    status: c.status,
    displayNumber: wa?.displayNumber ?? null,
    verifiedName: wa?.verifiedName ?? null,
    quality: wa?.quality ?? null,
    tier: wa?.tier ?? null,
    username: ig?.username ?? null,
    connectedAt: c.createdAt.toISOString(),
    statusReason: c.statusReason ?? null,
    lastWebhookAt: c.lastWebhookAt?.toISOString() ?? null,
    tokenExpiresAt: c.tokenExpiresAt?.toISOString() ?? null,
    checkedAt: c.tokenCheckedAt?.toISOString() ?? null,
  };
}

/**
 * Connect WhatsApp through Embedded Signup (M1-16; requirements §10.2, FR-CH-01). Every Meta
 * step runs first; the channel is stored only when all of them succeed, in one transaction.
 * Logs name the step and Meta's error code only: never the code, token or PIN (rule 7).
 */
@Injectable()
export class ChannelsService {
  private readonly logger = new Logger(ChannelsService.name);
  private readonly box: SecretBox;

  constructor(
    private readonly repo: ChannelsRepository,
    private readonly audit: AuditService,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(ENV) private readonly env: AppEnv,
  ) {
    this.box = createSecretBox(env.ENCRYPTION_KEY);
  }

  whatsappConfig(): WhatsappConfigResponse {
    return {
      appId: this.env.META_APP_ID,
      configId: this.env.META_ES_CONFIG_ID,
      graphVersion: this.env.META_GRAPH_VERSION,
      sdkUrl: this.env.META_SDK_URL,
    };
  }

  async list(tenantId: string, userId: string): Promise<ChannelResponse[]> {
    return (await this.repo.list(tenantId, userId)).map(toChannelResponse);
  }

  async connectWhatsapp(
    tenantId: string,
    userId: string,
    input: EmbeddedSignupRequest,
    ip?: string,
  ): Promise<ChannelResponse> {
    const limit = BETA_CHANNEL_LIMITS.whatsapp;
    // 1–2. Cheap checks first, so a refused connect makes no Meta call at all.
    if ((await this.repo.activeWhatsappCount(tenantId, userId)) >= limit) {
      throw new AppError('PLAN_LIMIT_REACHED', { message: whatsappLimitMessage(limit) });
    }
    if (await this.repo.anyRouted(tenantId, userId, 'wa_phone_number', [input.phoneNumberId])) {
      throw new AppError('CONFLICT', { message: NUMBER_TAKEN_MESSAGE });
    }

    // 3–7. Meta, server side. Registration and subscription are safe to repeat on a retry.
    const { accessToken } = await this.step('exchange', () =>
      exchangeCode(this.graph, {
        appId: this.env.META_APP_ID,
        appSecret: this.env.META_APP_SECRET,
        code: input.code,
      }),
    );
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.step('register', () =>
      registerPhoneNumber(this.graph, accessToken, input.phoneNumberId, pin),
    );
    await this.step('subscribe', () => subscribeApp(this.graph, accessToken, input.wabaId));
    const details = await this.step('details', () =>
      getPhoneNumberDetails(this.graph, accessToken, input.phoneNumberId),
    );
    const templates = await this.step('templates', () =>
      listMessageTemplates(this.graph, accessToken, input.wabaId),
    );

    const channel = await this.repo.createWhatsapp(
      tenantId,
      userId,
      {
        id: uuidv7(),
        name: details.verifiedName ?? details.displayNumber ?? 'WhatsApp',
        phoneNumberId: input.phoneNumberId,
        meta: { wabaId: input.wabaId, ...details },
        credentialsEnc: sealWhatsappCredentials(this.box, { accessToken, pin }),
        templates,
      },
      limit,
    );
    await this.audit.record({
      tenantId,
      actor: { type: 'user', id: userId },
      action: 'channel.connected',
      target: { type: 'channel', id: channel.id },
      metadata: {
        type: 'whatsapp',
        phoneNumberId: input.phoneNumberId,
        wabaId: input.wabaId,
        templates: templates.length,
      },
      ip,
    });
    this.logger.log({ channelId: channel.id, templates: templates.length }, 'WhatsApp connected');
    return toChannelResponse(channel);
  }

  /** Run one Meta step; any failure becomes 502 CHANNEL_CONNECT_FAILED in plain language. */
  private async step<T>(step: ConnectStep, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const { message, metaCode, fbtraceId } = describeConnectError(step, error);
      this.logger.warn({ step, metaCode, fbtraceId }, 'WhatsApp connect step failed');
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
