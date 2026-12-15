import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { and, eq, isNull, webhookEvents, type Database } from '@setubandh/db';
import { META_EVENT_JOB, META_QUEUE, metaEventJobSchema } from '@setubandh/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { DATABASE } from '../../core/database';

export type MetaEventOutcome =
  | { status: 'processed'; routed: boolean }
  | { status: 'already_processed' }
  | { status: 'missing' };

/**
 * Processes stored Meta deliveries (M1-15). For now it only marks each event processed, with
 * `error = 'unrouted'` when no workspace owns its assets; the inbound pipeline (M1-18) replaces
 * the body. Idempotent: an event that is already processed is skipped, and the update only
 * applies while `processed_at` is still null, so two concurrent runs mark it once.
 * Logs carry the event id and outcome only (rule 7).
 */
@Processor(META_QUEUE)
export class MetaEventProcessor extends WorkerHost {
  private readonly logger = new Logger(MetaEventProcessor.name);

  constructor(@Inject(DATABASE) private readonly db: Database) {
    super();
  }

  async process(job: Job): Promise<MetaEventOutcome> {
    if (job.name !== META_EVENT_JOB) throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const parsed = metaEventJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid meta.event job');
    const { webhookEventId } = parsed.data;

    const [event] = await this.db.platform
      .select({ tenantId: webhookEvents.tenantId, processedAt: webhookEvents.processedAt })
      .from(webhookEvents)
      .where(eq(webhookEvents.id, webhookEventId))
      .limit(1);
    if (!event) {
      this.logger.warn({ jobId: job.id, webhookEventId }, 'Meta event not found');
      return { status: 'missing' };
    }
    if (event.processedAt) return { status: 'already_processed' };

    const routed = event.tenantId !== null;
    const updated = await this.db.platform
      .update(webhookEvents)
      .set({ processedAt: new Date(), error: routed ? null : 'unrouted' })
      .where(and(eq(webhookEvents.id, webhookEventId), isNull(webhookEvents.processedAt)))
      .returning({ id: webhookEvents.id });
    if (updated.length === 0) return { status: 'already_processed' };
    this.logger.log({ jobId: job.id, webhookEventId, routed }, 'Meta event processed');
    return { status: 'processed', routed };
  }
}
