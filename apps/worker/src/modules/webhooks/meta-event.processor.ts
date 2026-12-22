import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import {
  parseInstagramWebhook,
  parseMessengerWebhook,
  parseWhatsAppWebhook,
} from '@setubandh/channels';
import {
  and,
  channelRoutes,
  channels,
  eq,
  isNull,
  ne,
  or,
  sql,
  waTemplates,
  webhookEvents,
  type Database,
} from '@setubandh/db';
import {
  CHANNELS_QUEUE,
  TEMPLATES_SYNC_JOB,
  WA_TEMPLATE_STATUSES,
  type TemplatesSyncJob,
  type WaTemplateStatus,
  MEDIA_DOWNLOAD_JOB,
  MEDIA_QUEUE,
  META_EVENT_JOB,
  NOTIFICATIONS_INBOUND_JOB,
  NOTIFICATIONS_QUEUE,
  type NotificationsInboundJob,
  META_QUEUE,
  metaEventJobSchema,
  type MediaDownloadJob,
  type ChannelRouteType,
  type MessagingChannel,
  type MetaAssetIds,
} from '@setubandh/shared';
import { DelayedError, Queue, UnrecoverableError, type Job } from 'bullmq';
import { DATABASE } from '../../core/database';
import { ENV, type AppEnv } from '../../core/env';
import { AppEvents } from '../../core/events';
import { InboxRepository, type StatusOutcome, type StoredMessage } from '../inbox';
import { MessagingProfiles, profileKey } from './messaging-profiles';

export type MetaEventOutcome =
  | {
      status: 'processed';
      routed: boolean;
      stored?: number;
      duplicates?: number;
      statuses?: number;
      error?: 'status_target_missing';
    }
  | { status: 'already_processed' }
  | { status: 'missing' };

/** The "not processed yet" guard; a replay (M1-30) overwrites the earlier result instead. */
const unprocessed = (replay: boolean) => (replay ? undefined : isNull(webhookEvents.processedAt));

/**
 * How often, and for how long, an echo or a receipt waits for what came before it. The limit covers
 * every retry of the earlier delivery (2, 4, 8 and 16 seconds).
 */
const ORDER_CHECK_MS = 250;
export const EVENT_ORDER_MAX_WAIT_MS = 30_000;

/** A status arrived before its message: BullMQ retries the whole event with backoff. */
export class StatusTargetMissingError extends Error {
  constructor() {
    super('A status refers to a message that is not stored yet');
    this.name = 'StatusTargetMissingError';
  }
}

/**
 * An echo arrived while a reply to that customer was still being sent (M1-25): retry, so it is
 * recognised as our own message instead of being stored as "Sent outside Orbit".
 */
export class EchoBeforeSendError extends Error {
  constructor() {
    super('An echo arrived before its send was recorded');
    this.name = 'EchoBeforeSendError';
  }
}

/** Meta's template event as a stored status (`REJECTED`, `APPROVED`, …); anything new is UNKNOWN. */
function templateStatus(event: string): WaTemplateStatus {
  const upper = event.toUpperCase();
  // A flagged template is still approved (its quality dropped); a reinstated one is approved again.
  if (upper === 'FLAGGED' || upper === 'REINSTATED') return 'APPROVED';
  return (WA_TEMPLATE_STATUSES as readonly string[]).includes(upper)
    ? (upper as WaTemplateStatus)
    : 'UNKNOWN';
}

interface EventRun {
  /** BullMQ's lock on the job, needed to put it back. */
  token: string | undefined;
  replay: boolean;
  /** The last workspace of the delivery: its transaction marks the event processed. */
  isLast: boolean;
  /** What went wrong for a workspace before this one, to record on the event. */
  error: 'status_target_missing' | null;
}

/** Thrown inside the transaction when another run already processed the event. */
class AlreadyProcessed extends Error {}

/**
 * Processes stored Meta deliveries (M1-15 stub, M1-18 pipeline; requirements §10.4).
 * One `withTenant` transaction per event applies every message and status and marks the event
 * processed, so a crash or a concurrent run leaves either all of it or none of it (a delivery for
 * several workspaces: one transaction each, the last one marks it). Events and
 * media jobs go out after the commit. Logs carry ids and counts only (rule 7).
 */
// Several at once, so one slow profile lookup does not hold up every workspace. Messages may be
// stored in any order: writes take a lock per channel and sender, and threads sort by send time.
// What refers to an earlier message waits for it (`isBehindEarlier`).
@Processor(META_QUEUE, { concurrency: 5 })
export class MetaEventProcessor extends WorkerHost {
  private readonly logger = new Logger(MetaEventProcessor.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly inbox: InboxRepository,
    private readonly events: AppEvents,
    @InjectQueue(MEDIA_QUEUE) private readonly mediaQueue: Queue,
    @InjectQueue(CHANNELS_QUEUE) private readonly channelsQueue: Queue,
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly notificationsQueue: Queue,
    private readonly profiles: MessagingProfiles,
    @Inject(ENV) private readonly env: AppEnv,
  ) {
    super();
  }

  async process(job: Job, token?: string): Promise<MetaEventOutcome> {
    if (job.name !== META_EVENT_JOB) throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const parsed = metaEventJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid meta.event job');
    const { webhookEventId } = parsed.data;
    const replay = parsed.data.replay === true;

    const [event] = await this.db.platform
      .select({
        tenantId: webhookEvents.tenantId,
        processedAt: webhookEvents.processedAt,
        payload: webhookEvents.payload,
        externalIds: webhookEvents.externalIds,
      })
      .from(webhookEvents)
      .where(eq(webhookEvents.id, webhookEventId))
      .limit(1);
    if (!event) {
      this.logger.warn({ jobId: job.id, webhookEventId }, 'Meta event not found');
      return { status: 'missing' };
    }
    // Admin lite replay (M1-30) runs a processed event again; storing stays idempotent.
    if (event.processedAt && !replay) return { status: 'already_processed' };

    // The API leaves an event without a workspace when none, or more than one, owns its assets.
    // Look again here: a channel may have been connected since (a replay), and one delivery can
    // carry messages of several workspaces.
    const owners = event.tenantId ? [event.tenantId] : await this.route(webhookEventId, event);
    if (owners.length === 0) {
      const updated = await this.db.platform
        .update(webhookEvents)
        .set({ processedAt: new Date(), error: 'unrouted' })
        .where(and(eq(webhookEvents.id, webhookEventId), unprocessed(replay)))
        .returning({ id: webhookEvents.id });
      if (updated.length === 0) return { status: 'already_processed' };
      this.logger.log({ jobId: job.id, webhookEventId, routed: false }, 'Meta event processed');
      return { status: 'processed', routed: false };
    }

    // Each workspace runs in its own transaction, where RLS shows it only its own channels, so it
    // takes only its own messages out of the delivery. The last one marks the event processed: a
    // failure before that runs all of them again, and what is already stored counts as duplicates.
    const total: MetaEventOutcome & { status: 'processed' } = {
      status: 'processed',
      routed: true,
      stored: 0,
      duplicates: 0,
      statuses: 0,
    };
    for (const [i, tenantId] of owners.entries()) {
      const outcome = await this.apply(job, webhookEventId, tenantId, event.payload, {
        token,
        replay,
        isLast: i === owners.length - 1,
        error: total.error ?? null,
      });
      if (outcome.status !== 'processed') return outcome;
      total.stored! += outcome.stored ?? 0;
      total.duplicates! += outcome.duplicates ?? 0;
      total.statuses! += outcome.statuses ?? 0;
      if (outcome.error) total.error = outcome.error;
    }
    return total;
  }

  /** Everything in the delivery that belongs to one workspace. */
  private async apply(
    job: Job,
    webhookEventId: string,
    tenantId: string,
    payload: unknown,
    run: EventRun,
  ): Promise<MetaEventOutcome> {
    const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
    const object = (payload as { object?: unknown } | null)?.object;
    if (object === 'page' || object === 'instagram') {
      return this.processMessaging(job, webhookEventId, tenantId, payload, object, run);
    }
    const parsedEvents = parseWhatsAppWebhook(payload);
    const stored: StoredMessage[] = [];
    const moved: Extract<StatusOutcome, { result: 'applied' }>[] = [];
    let duplicates = 0;
    let statuses = 0;
    let missing = 0;
    let parseErrors = 0;
    const templateChannels = new Set<string>();

    try {
      await this.db.withTenant(tenantId, null, async (tx) => {
        const channelIds = new Map<string | null, string | null>();
        const channelFor = async (phoneNumberId: string | null) => {
          if (!channelIds.has(phoneNumberId))
            channelIds.set(phoneNumberId, await this.inbox.channelFor(tx, phoneNumberId));
          return channelIds.get(phoneNumberId)!;
        };

        for (const e of parsedEvents) {
          if (e.kind === 'message') {
            const channelId = await channelFor(e.phoneNumberId);
            if (!channelId) continue;
            const outcome = await this.inbox.storeInbound(
              tx,
              tenantId,
              { id: channelId, type: 'whatsapp' },
              e,
              { name: e.profileName, username: null },
            );
            if (outcome.result === 'stored') stored.push(outcome);
            else if (outcome.result === 'duplicate') duplicates += 1;
          } else if (e.kind === 'status') {
            const channelId = await channelFor(e.phoneNumberId);
            if (!channelId) continue;
            const outcome = await this.inbox.applyStatus(tx, channelId, e);
            if (outcome.result === 'missing') missing += 1;
            else statuses += 1;
            if (outcome.result === 'applied') moved.push(outcome);
          } else if (e.kind === 'parse_error') {
            parseErrors += 1;
          } else if (e.kind === 'template_status') {
            // M1-22: apply the new status now; a full sync after the commit picks up the rest.
            if (!e.wabaId) continue;
            const [channel] = await tx
              .select({ id: channels.id })
              .from(channels)
              .where(
                and(
                  eq(channels.type, 'whatsapp'),
                  sql`${channels.externalMeta}->>'wabaId' = ${e.wabaId}`,
                ),
              )
              .limit(1);
            if (!channel) continue;
            await tx
              .update(waTemplates)
              .set({
                status: templateStatus(e.status),
                rejectedReason: e.reason,
                updatedAt: sql`now()`,
              })
              .where(
                and(
                  eq(waTemplates.channelId, channel.id),
                  eq(waTemplates.name, e.name),
                  eq(waTemplates.language, e.language),
                ),
              );
            templateChannels.add(channel.id);
          }
          // Quality and account updates: M1-26.
        }

        if (missing > 0 && !lastAttempt) throw new StatusTargetMissingError();

        await this.inbox.touchChannels(tx, [...channelIds.values()]);
        await this.markProcessed(
          tx,
          webhookEventId,
          missing > 0 ? 'status_target_missing' : null,
          run,
        );
      });
    } catch (error) {
      if (error instanceof AlreadyProcessed) return { status: 'already_processed' };
      if (error instanceof StatusTargetMissingError) {
        this.logger.log(
          { jobId: job.id, webhookEventId, tenantId, attempt: job.attemptsMade + 1 },
          'Status before its message; retrying later',
        );
      }
      throw error;
    }

    await this.afterCommit(tenantId, stored, moved);
    for (const channelId of templateChannels) {
      const data: TemplatesSyncJob = { tenantId, channelId };
      // One sync per channel at a time; a finished job is removed so the next update syncs again.
      await this.channelsQueue.add(TEMPLATES_SYNC_JOB, data, {
        jobId: `templates-${channelId}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: 100,
      });
    }
    const result: MetaEventOutcome = {
      status: 'processed',
      routed: true,
      stored: stored.length,
      duplicates,
      statuses,
      ...(missing > 0 ? { error: 'status_target_missing' as const } : {}),
    };
    this.logger.log(
      { jobId: job.id, webhookEventId, tenantId, ...result, parseErrors },
      'Meta event processed',
    );
    return result;
  }

  /**
   * Messenger and Instagram deliveries (M1-25). Profiles of new customers are looked up first
   * (network, outside the transaction); then one `withTenant` transaction stores messages and
   * echoes, applies deliveries and reads, and marks the event processed.
   */
  private async processMessaging(
    job: Job,
    webhookEventId: string,
    tenantId: string,
    payload: unknown,
    object: 'page' | 'instagram',
    run: EventRun,
  ): Promise<MetaEventOutcome> {
    const type: MessagingChannel = object === 'page' ? 'messenger' : 'instagram';
    const parsed =
      type === 'messenger' ? parseMessengerWebhook(payload) : parseInstagramWebhook(payload);
    const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);

    const about = parsed.flatMap((e) => {
      if (e.kind === 'echo') return e.appId === this.env.META_APP_ID ? [] : [e.to];
      return e.kind === 'delivery' || e.kind === 'read' ? [e.customer] : [];
    });
    if (await this.isBehindEarlier(job, webhookEventId, tenantId, about)) {
      // Not an attempt: BullMQ puts the job back and does not count it.
      await job.moveToDelayed(Date.now() + ORDER_CHECK_MS, run.token);
      throw new DelayedError();
    }

    // Channels and the customers we cannot name yet (read only).
    const { channelIds, needs } = await this.db.withTenant(tenantId, null, async (tx) => {
      const ids = new Map<string, string | null>();
      const senders = new Map<string, string[]>();
      for (const e of parsed) {
        if (e.kind === 'parse_error' || !e.assetId) continue;
        if (!ids.has(e.assetId))
          ids.set(e.assetId, await this.inbox.channelByAsset(tx, type, e.assetId));
        const channelId = ids.get(e.assetId);
        if (channelId && e.kind === 'message') {
          senders.set(channelId, [...(senders.get(channelId) ?? []), e.from]);
        }
      }
      const unnamed = new Map<string, string[]>();
      for (const [channelId, from] of senders) {
        unnamed.set(channelId, await this.inbox.sendersWithoutProfile(tx, channelId, from));
      }
      return { channelIds: ids, needs: unnamed };
    });
    const profiles = await this.profiles.lookup(tenantId, type, needs);

    const stored: StoredMessage[] = [];
    const moved: Extract<StatusOutcome, { result: 'applied' }>[] = [];
    let duplicates = 0;
    let statuses = 0;
    let parseErrors = 0;
    let ownEchoes = 0;
    try {
      await this.db.withTenant(tenantId, null, async (tx) => {
        for (const e of parsed) {
          if (e.kind === 'parse_error') {
            parseErrors += 1;
            continue;
          }
          const channelId = e.assetId ? channelIds.get(e.assetId) : null;
          if (!channelId) continue;
          if (e.kind === 'message') {
            const outcome = await this.inbox.storeInbound(
              tx,
              tenantId,
              { id: channelId, type },
              e,
              profiles.get(profileKey(channelId, e.from)) ?? null,
            );
            if (outcome.result === 'stored') stored.push(outcome);
            else if (outcome.result === 'duplicate') duplicates += 1;
          } else if (e.kind === 'echo') {
            // Our own sends come back as echoes too: they are already in the thread.
            if (e.appId !== null && e.appId === this.env.META_APP_ID) {
              ownEchoes += 1;
              continue;
            }
            if (!lastAttempt && (await this.inbox.hasSendInFlight(tx, channelId, e.to))) {
              throw new EchoBeforeSendError();
            }
            const outcome = await this.inbox.storeEcho(tx, tenantId, channelId, e);
            if (outcome.result === 'stored') stored.push(outcome);
            else if (outcome.result === 'duplicate') duplicates += 1;
          } else if (e.kind === 'delivery') {
            for (const externalId of e.externalIds) {
              const outcome = await this.inbox.applyStatus(tx, channelId, {
                externalId,
                status: 'delivered',
                error: null,
              });
              if (outcome.result === 'applied') moved.push(outcome);
              if (outcome.result !== 'missing') statuses += 1;
            }
          } else {
            if (e.externalId) {
              const outcome = await this.inbox.applyStatus(tx, channelId, {
                externalId: e.externalId,
                status: 'read',
                error: null,
              });
              if (outcome.result === 'applied') moved.push(outcome);
              if (outcome.result !== 'missing') statuses += 1;
            }
            if (e.watermark) {
              const read = await this.inbox.applyReadWatermark(
                tx,
                channelId,
                e.customer,
                new Date(e.watermark),
              );
              moved.push(...read);
              statuses += read.length;
            }
          }
        }
        await this.inbox.touchChannels(tx, [...channelIds.values()]);
        await this.markProcessed(tx, webhookEventId, null, run);
      });
    } catch (error) {
      if (error instanceof AlreadyProcessed) return { status: 'already_processed' };
      if (error instanceof EchoBeforeSendError) {
        this.logger.log(
          { jobId: job.id, webhookEventId, tenantId, attempt: job.attemptsMade + 1 },
          'Echo before its send was recorded; retrying later',
        );
      }
      throw error;
    }

    await this.afterCommit(tenantId, stored, moved);
    const result: MetaEventOutcome = {
      status: 'processed',
      routed: true,
      stored: stored.length,
      duplicates,
      statuses,
    };
    this.logger.log(
      { jobId: job.id, webhookEventId, tenantId, channel: type, ...result, parseErrors, ownEchoes },
      'Meta event processed',
    );
    return result;
  }

  /**
   * An earlier delivery about one of these customers is not processed yet: another job has it, or
   * it failed and is being retried. An echo stored before the customer's first message would find
   * no conversation and be lost.
   */
  private async isBehindEarlier(
    job: Job,
    webhookEventId: string,
    tenantId: string,
    customers: string[],
  ): Promise<boolean> {
    if (customers.length === 0) return false;
    if (!(Date.now() - job.timestamp < EVENT_ORDER_MAX_WAIT_MS)) return false;
    const [earlier] = await this.db.platform
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.tenantId, tenantId),
          isNull(webhookEvents.processedAt),
          ne(webhookEvents.id, webhookEventId),
          sql`${webhookEvents.createdAt} < (SELECT own.created_at FROM webhook_events own WHERE own.id = ${webhookEventId})`,
          or(
            ...[...new Set(customers)].map(
              (id) => sql`strpos(${webhookEvents.payload}::text, ${id}) > 0`,
            ),
          ),
        ),
      )
      .limit(1);
    return earlier !== undefined;
  }

  /** Marks the event processed inside the transaction; another run got there first → rollback. */
  private async markProcessed(
    tx: Parameters<Parameters<Database['withTenant']>[2]>[0],
    webhookEventId: string,
    error: string | null,
    { replay, isLast, error: earlier }: EventRun,
  ): Promise<void> {
    if (!isLast) return;
    const marked = await tx
      .update(webhookEvents)
      .set({ processedAt: sql`now()`, error: error ?? earlier })
      .where(and(eq(webhookEvents.id, webhookEventId), unprocessed(replay)))
      .returning({ id: webhookEvents.id });
    if (marked.length === 0) throw new AlreadyProcessed();
  }

  /** The workspaces that own the event's assets now. A single one is recorded on the event. */
  private async route(
    webhookEventId: string,
    { externalIds }: { externalIds: MetaAssetIds },
  ): Promise<string[]> {
    const pairs = Object.entries(externalIds).flatMap(([type, ids]) =>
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
    const owners = rows.map((r) => r.tenantId).sort();
    if (owners.length === 1) {
      await this.db.platform
        .update(webhookEvents)
        .set({ tenantId: owners[0]! })
        .where(eq(webhookEvents.id, webhookEventId));
    }
    return owners;
  }

  private async afterCommit(
    tenantId: string,
    stored: StoredMessage[],
    moved: Extract<StatusOutcome, { result: 'applied' }>[],
  ): Promise<void> {
    // Ticks move live in every open thread (M1-21).
    for (const status of moved) {
      await this.events.publish({
        type: 'message.status',
        tenantId,
        conversationId: status.conversationId,
        messageId: status.messageId,
        status: status.status,
      });
    }
    for (const message of stored) {
      if (message.attachmentId) {
        const data: MediaDownloadJob = { tenantId, attachmentId: message.attachmentId };
        await this.mediaQueue.add(MEDIA_DOWNLOAD_JOB, data, {
          jobId: message.attachmentId,
          attempts: 5,
          backoff: { type: 'exponential', delay: 2_000 },
        });
      }
      await this.events.publish({
        type: 'message.received',
        tenantId,
        conversationId: message.conversationId,
        messageId: message.messageId,
      });
      // Who hears about it (M1-29). The job id is the message id: a redelivered event, or a retry
      // of this job after the commit, notifies once.
      if (message.fromCustomer) {
        const notify: NotificationsInboundJob = {
          tenantId,
          conversationId: message.conversationId,
          messageId: message.messageId,
          opened: message.opened,
        };
        try {
          await this.notificationsQueue.add(NOTIFICATIONS_INBOUND_JOB, notify, {
            jobId: `inbound-${message.messageId}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 1_000 },
            removeOnComplete: { age: 3600 },
            removeOnFail: { age: 86_400 },
          });
        } catch (error) {
          // The message is stored and shown live; a lost notification is logged, not retried.
          this.logger.warn(
            { tenantId, messageId: message.messageId, err: (error as Error).message },
            'Could not queue inbound notifications',
          );
        }
      }
    }
  }
}
