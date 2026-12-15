import { Inject, Injectable } from '@nestjs/common';
import { and, channelRoutes, eq, or, webhookEvents, type Database } from '@setubandh/db';
import type { ChannelRouteType, MetaAssetIds } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

/**
 * Platform scope (requirements §11.2): `channel_routes` and `webhook_events` are read and written
 * before any workspace is known. Every query names the asset ids or the event id explicitly.
 */
@Injectable()
export class WebhooksRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The distinct workspaces owning any of these assets (normally zero or one). */
  async tenantsFor(assetIds: MetaAssetIds): Promise<string[]> {
    const pairs = Object.entries(assetIds).flatMap(([type, ids]) =>
      (ids ?? []).map((id) => ({ type: type as ChannelRouteType, id })),
    );
    if (pairs.length === 0) return [];
    const rows = await this.db.platform
      .selectDistinct({ tenantId: channelRoutes.tenantId })
      .from(channelRoutes)
      .where(
        or(
          ...pairs.map((p) =>
            and(eq(channelRoutes.externalType, p.type), eq(channelRoutes.externalId, p.id)),
          ),
        ),
      );
    return rows.map((r) => r.tenantId);
  }

  async insertMetaEvent(row: {
    tenantId: string | null;
    externalIds: MetaAssetIds;
    payload: unknown;
  }): Promise<string> {
    const [created] = await this.db.platform
      .insert(webhookEvents)
      .values({ source: 'meta', signatureValid: true, ...row })
      .returning({ id: webhookEvents.id });
    return created!.id;
  }
}
