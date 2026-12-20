import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import {
  GraphClient,
  listMessageTemplates,
  openWhatsappCredentials,
  type SecretBox,
} from '@setubandh/channels';
import {
  and,
  channels,
  eq,
  inArray,
  ne,
  sql,
  waTemplates,
  type Database,
  type WhatsappChannelMeta,
} from '@setubandh/db';
import {
  CHANNELS_QUEUE,
  TEMPLATES_SYNC_JOB,
  templatesSyncJobSchema,
  type TemplatesSyncJob,
} from '@setubandh/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { DATABASE } from '../../core/database';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

export type TemplatesSyncOutcome =
  | { status: 'synced'; templates: number; removed: number }
  | { status: 'skipped'; reason: 'missing' | 'not_whatsapp' | 'disconnected' };

/**
 * `templates.sync` (M1-22; FR-TPL-01): fetches the channel's templates from its WABA and makes
 * `wa_templates` match: new and changed ones are upserted on (channel, name, language), and ones
 * Meta no longer lists are marked `DELETED` (kept, so old messages still make sense). Idempotent.
 * A failed fetch throws and BullMQ retries. Logs carry ids and counts only (rule 7).
 */
@Processor(CHANNELS_QUEUE)
export class TemplatesSyncProcessor extends WorkerHost {
  private readonly logger = new Logger(TemplatesSyncProcessor.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {
    super();
  }

  async process(job: Job): Promise<TemplatesSyncOutcome> {
    if (job.name !== TEMPLATES_SYNC_JOB) throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const parsed = templatesSyncJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid templates.sync job');
    const data: TemplatesSyncJob = parsed.data;

    const [channel] = await this.db.withTenant(data.tenantId, null, (tx) =>
      tx
        .select({
          type: channels.type,
          status: channels.status,
          meta: channels.externalMeta,
          credentials: channels.credentialsEnc,
        })
        .from(channels)
        .where(eq(channels.id, data.channelId))
        .limit(1),
    );
    if (!channel) return { status: 'skipped', reason: 'missing' };
    if (channel.type !== 'whatsapp') return { status: 'skipped', reason: 'not_whatsapp' };
    if (channel.status === 'disconnected') return { status: 'skipped', reason: 'disconnected' };

    const { accessToken } = openWhatsappCredentials(this.box, channel.credentials);
    const templates = await listMessageTemplates(
      this.graph,
      accessToken,
      (channel.meta as WhatsappChannelMeta).wabaId,
    );

    const removed = await this.db.withTenant(data.tenantId, null, async (tx) => {
      for (const t of templates) {
        const values = {
          category: t.category,
          status: t.status,
          components: t.components,
          quality: t.quality,
          rejectedReason: t.rejectedReason,
          externalId: t.externalId,
        };
        await tx
          .insert(waTemplates)
          .values({
            tenantId: data.tenantId,
            channelId: data.channelId,
            name: t.name,
            language: t.language,
            ...values,
          })
          .onConflictDoUpdate({
            target: [waTemplates.channelId, waTemplates.name, waTemplates.language],
            set: { ...values, updatedAt: sql`now()` },
          });
      }
      const listed = new Set(templates.map((t) => `${t.name}/${t.language}`));
      const stored = await tx
        .select({ id: waTemplates.id, name: waTemplates.name, language: waTemplates.language })
        .from(waTemplates)
        .where(and(eq(waTemplates.channelId, data.channelId), ne(waTemplates.status, 'DELETED')));
      const missing = stored.filter((t) => !listed.has(`${t.name}/${t.language}`)).map((t) => t.id);
      const gone =
        missing.length === 0
          ? []
          : await tx
              .update(waTemplates)
              .set({ status: 'DELETED', updatedAt: sql`now()` })
              .where(inArray(waTemplates.id, missing))
              .returning({ id: waTemplates.id });
      return gone.length;
    });

    this.logger.log(
      {
        jobId: job.id,
        tenantId: data.tenantId,
        channelId: data.channelId,
        templates: templates.length,
        removed,
      },
      'Templates synced',
    );
    return { status: 'synced', templates: templates.length, removed };
  }
}
