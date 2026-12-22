import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  GraphClient,
  MetaMessagingSender,
  openPageCredentials,
  type SecretBox,
} from '@setubandh/channels';
import { channels, eq, type Database, type MessengerChannelMeta } from '@setubandh/db';
import type { MessagingChannel } from '@setubandh/shared';
import { DATABASE } from '../../core/database';
import type { SenderProfile } from '../inbox';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** At most this many Graph lookups per webhook delivery; the rest are named on a later message. */
export const PROFILE_LOOKUPS_PER_EVENT = 10;

export const profileKey = (channelId: string, customer: string) => `${channelId}:${customer}`;

/**
 * Names for Messenger and Instagram customers seen for the first time (M1-25). The webhook carries
 * only their page-scoped id, so the worker asks Graph with the Page token, before the inbox
 * transaction (no network call holds it open). A failed lookup is skipped: the contact gets a
 * fallback name and the next message tries again. Logs carry ids and Meta's error code only.
 */
@Injectable()
export class MessagingProfiles {
  private readonly logger = new Logger(MessagingProfiles.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {}

  /** `needs`: channel id → customer ids. Returns profiles keyed by `profileKey`. */
  async lookup(
    tenantId: string,
    type: MessagingChannel,
    needs: Map<string, string[]>,
  ): Promise<Map<string, SenderProfile>> {
    const found = new Map<string, SenderProfile>();
    let budget = PROFILE_LOOKUPS_PER_EVENT;
    for (const [channelId, customers] of needs) {
      if (budget <= 0 || customers.length === 0) break;
      const [channel] = await this.db.withTenant(tenantId, null, (tx) =>
        tx
          .select({ credentials: channels.credentialsEnc, meta: channels.externalMeta })
          .from(channels)
          .where(eq(channels.id, channelId))
          .limit(1),
      );
      if (!channel?.credentials) continue;
      const sender = new MetaMessagingSender(this.graph, {
        channel: type,
        pageId: (channel.meta as MessengerChannelMeta).pageId,
        accessToken: openPageCredentials(this.box, channel.credentials).pageAccessToken,
      });
      for (const customer of customers.slice(0, budget)) {
        budget -= 1;
        try {
          found.set(profileKey(channelId, customer), await sender.profile(customer));
        } catch (error) {
          this.logger.warn(
            { tenantId, channelId, code: (error as { code?: number }).code ?? null },
            'Customer profile lookup failed',
          );
        }
      }
    }
    return found;
  }
}
