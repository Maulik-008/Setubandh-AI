import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  constantTimeEquals,
  isValidMetaSignature,
  summariseMetaDelivery,
} from '@setubandh/channels';
import { AppError, metaVerifyQuerySchema } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { META_EVENT_QUEUE, type MetaEventQueue } from './meta-event.queue';
import { WebhooksRepository } from './webhooks.repository';

/** How a delivery was routed: one workspace, none, or several (the worker gives each its part). */
export type RoutingResult = 'routed' | 'unrouted' | 'ambiguous';

/**
 * Meta webhook ingress (M1-15; requirements §10.4, rule 6): verify, store, enqueue, answer.
 * All interpretation happens in the worker. Logs carry the event id, the object type and the
 * routing result only: never the payload, phone numbers or message text (rule 7).
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly repo: WebhooksRepository,
    @Inject(META_EVENT_QUEUE) private readonly queue: MetaEventQueue,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  /** Meta's subscription handshake: echo the challenge when the verify token matches. */
  verifySubscription(query: unknown): string {
    const parsed = metaVerifyQuerySchema.safeParse(query);
    if (
      !parsed.success ||
      parsed.data['hub.mode'] !== 'subscribe' ||
      !constantTimeEquals(parsed.data['hub.verify_token'], this.env.META_VERIFY_TOKEN)
    ) {
      throw new AppError('FORBIDDEN', { message: 'The verify token does not match.' });
    }
    this.logger.log('Meta webhook subscription verified');
    return parsed.data['hub.challenge'];
  }

  /**
   * Check the signature on the exact bytes received, then store and enqueue. A bad signature
   * stores nothing. A failure to store or enqueue propagates (500), so Meta retries; processing
   * is idempotent, so a repeated delivery is safe.
   */
  async receive(
    rawBody: Buffer | undefined,
    signature: string | undefined,
    payload: unknown,
  ): Promise<void> {
    if (!rawBody || !isValidMetaSignature(rawBody, signature, this.env.META_APP_SECRET)) {
      throw new AppError('UNAUTHENTICATED', { message: 'The request signature is not valid.' });
    }
    const { object, assetIds } = summariseMetaDelivery(payload);
    const tenants = await this.repo.tenantsFor(assetIds);
    const routing: RoutingResult =
      tenants.length === 1 ? 'routed' : tenants.length === 0 ? 'unrouted' : 'ambiguous';
    const tenantId = routing === 'routed' ? tenants[0]! : null;
    const webhookEventId = await this.repo.insertMetaEvent({
      tenantId,
      externalIds: assetIds,
      payload,
    });
    await this.queue.enqueue(webhookEventId);
    this.logger.log({ webhookEventId, object, routing, tenantId }, 'Meta webhook stored');
  }
}
