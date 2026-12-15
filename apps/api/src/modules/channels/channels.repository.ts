import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  channelRoutes,
  channels,
  count,
  eq,
  inArray,
  sql,
  waTemplates,
  type Database,
  type TenantTx,
  type WhatsappChannelMeta,
} from '@setubandh/db';
import { AppError, type ChannelRouteType } from '@setubandh/shared';
import type { MessageTemplate } from '@setubandh/channels';
import { DATABASE } from '../../core/database';

export type ChannelRow = typeof channels.$inferSelect;

export interface NewWhatsappChannel {
  id: string;
  name: string;
  phoneNumberId: string;
  meta: WhatsappChannelMeta;
  credentialsEnc: string;
  templates: MessageTemplate[];
}

/**
 * Channels and templates are tenant data (RLS through withTenant). `channel_routes` is platform
 * scope: it is read and written inside the same tenant transaction, always by explicit asset id,
 * so the channel and its routes are stored together or not at all.
 */
@Injectable()
export class ChannelsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  list(tenantId: string, userId: string): Promise<ChannelRow[]> {
    return this.db.withTenant(tenantId, userId, (tx) =>
      tx
        .select()
        .from(channels)
        .where(eq(channels.tenantId, tenantId))
        .orderBy(asc(channels.createdAt)),
    );
  }

  /** WhatsApp channels that count towards the beta limit (every status but disconnected). */
  async activeWhatsappCount(tenantId: string, userId: string): Promise<number> {
    return this.db.withTenant(tenantId, userId, (tx) => this.countActive(tx, tenantId));
  }

  /** True when any workspace already routes one of these assets. */
  async anyRouted(
    tenantId: string,
    userId: string,
    type: ChannelRouteType,
    externalIds: string[],
  ): Promise<boolean> {
    const [row] = await this.db.withTenant(tenantId, userId, (tx) =>
      tx
        .select({ n: count() })
        .from(channelRoutes)
        .where(
          and(eq(channelRoutes.externalType, type), inArray(channelRoutes.externalId, externalIds)),
        ),
    );
    return (row?.n ?? 0) > 0;
  }

  /**
   * One transaction: the channel, its two routes and its templates. The limit is checked again
   * inside it, and the unique route index turns a concurrent connect of the same number into
   * CONFLICT, so two racing requests cannot both succeed.
   */
  async createWhatsapp(
    tenantId: string,
    userId: string,
    input: NewWhatsappChannel,
    limit: number,
  ): Promise<ChannelRow> {
    try {
      return await this.db.withTenant(tenantId, userId, async (tx) => {
        // Serialise connects within one workspace so the limit check below cannot race.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`channels:${tenantId}`}))`);
        if ((await this.countActive(tx, tenantId)) >= limit) {
          throw new AppError('PLAN_LIMIT_REACHED', { message: whatsappLimitMessage(limit) });
        }
        const [channel] = await tx
          .insert(channels)
          .values({
            id: input.id,
            tenantId,
            type: 'whatsapp',
            name: input.name,
            status: 'connected',
            externalId: input.phoneNumberId,
            externalMeta: input.meta,
            credentialsEnc: input.credentialsEnc,
          })
          .returning();
        await tx.insert(channelRoutes).values([
          {
            externalType: 'wa_phone_number',
            externalId: input.phoneNumberId,
            tenantId,
            channelId: input.id,
          },
          {
            externalType: 'wa_business_account',
            externalId: input.meta.wabaId,
            tenantId,
            channelId: input.id,
          },
        ]);
        if (input.templates.length > 0) {
          await tx.insert(waTemplates).values(
            input.templates.map((t) => ({
              tenantId,
              channelId: input.id,
              name: t.name,
              language: t.language,
              category: t.category,
              status: t.status,
              components: t.components,
              quality: t.quality,
              rejectedReason: t.rejectedReason,
              externalId: t.externalId,
            })),
          );
        }
        return channel!;
      });
    } catch (error) {
      if (isUniqueViolation(error, 'channel_routes_external_unique')) {
        throw new AppError('CONFLICT', { message: NUMBER_TAKEN_MESSAGE });
      }
      throw error;
    }
  }

  private async countActive(tx: TenantTx, tenantId: string): Promise<number> {
    const [row] = await tx
      .select({ n: count() })
      .from(channels)
      .where(
        and(
          eq(channels.tenantId, tenantId),
          eq(channels.type, 'whatsapp'),
          sql`${channels.status} <> 'disconnected'`,
        ),
      );
    return row?.n ?? 0;
  }
}

export const NUMBER_TAKEN_MESSAGE = 'This number is already connected to a workspace.';

export const whatsappLimitMessage = (limit: number) =>
  `Your plan allows ${limit} WhatsApp number${limit === 1 ? '' : 's'} per workspace during the beta. Contact us if you need more.`;

/** Postgres unique_violation (23505) on a named constraint, through Drizzle's wrapper. */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
  return cause?.code === '23505' && cause.constraint === constraint;
}
