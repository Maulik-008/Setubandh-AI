import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  debugToken,
  getPhoneNumberDetails,
  GraphClient,
  MetaApiError,
  openPageCredentials,
  openWhatsappCredentials,
  sendFailureReason,
  toChannelSendError,
  tokenProblem,
  type SecretBox,
} from '@setubandh/channels';
import {
  and,
  auditLogs,
  channelRoutes,
  channels,
  eq,
  notifications,
  tenants,
  type Database,
  type WhatsappChannelMeta,
} from '@setubandh/db';
import {
  CHANNEL_CHECK_JOB,
  EMAIL_QUEUE,
  EMAIL_SEND_JOB,
  type ChannelCheckJob,
  type ChannelStatusReason,
  type EmailJob,
} from '@setubandh/shared';
import { channelNeedsAttention } from '@setubandh/shared/email';
import type { Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { ENV, type AppEnv } from '../../core/env';
import { AppEvents } from '../../core/events';
import { WorkerNotificationsService } from './notifications.service';
import { PLATFORM_QUEUE } from './queue';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** What the email says the problem is (FR-CH-04: the reason in plain words). */
const PROBLEM_TEXT: Readonly<Record<ChannelStatusReason, string>> = {
  token_invalid:
    'Meta no longer accepts the connection to this channel, so it must be reconnected.',
  permission_missing:
    'A permission Setubandh AI needs for this channel was removed, so it must be reconnected with every permission allowed.',
  account_restricted:
    'Meta has restricted the account behind this channel. Check its status in Meta Business Suite.',
};

export type ChannelCheckOutcome =
  | { status: 'ok'; expiresAt: string | null }
  | { status: 'flagged'; reason: ChannelStatusReason; notified: boolean }
  | { status: 'skipped'; reason: 'missing' | 'disconnected' };

/**
 * Channel health (M1-26; requirements §10.9, FR-CH-04). `flag` moves a connected channel to
 * `needs_attention` once and tells the workspace's Owners and Admins (in-app and by email);
 * `check` is the daily token check. It lives in the platform module because the Owners' and
 * Admins' email addresses are platform rows (`users`); every channel row is still read and
 * written inside `withTenant`. Logs carry ids only (rule 7).
 */
@Injectable()
export class ChannelHealthService {
  private readonly logger = new Logger(ChannelHealthService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(ENV) private readonly env: AppEnv,
    @InjectQueue(PLATFORM_QUEUE) private readonly queue: Queue,
    @InjectQueue(EMAIL_QUEUE) private readonly emailQueue: Queue,
    private readonly events: AppEvents,
    private readonly notifications: WorkerNotificationsService,
  ) {}

  /** The daily fan-out: one check per channel that still has routes (not disconnected). */
  async fanOut(today = new Date()): Promise<number> {
    const rows = await this.db.platform
      .selectDistinct({ tenantId: channelRoutes.tenantId, channelId: channelRoutes.channelId })
      .from(channelRoutes);
    const day = today.toISOString().slice(0, 10);
    for (const row of rows) {
      const data: ChannelCheckJob = { tenantId: row.tenantId, channelId: row.channelId };
      await this.queue.add(CHANNEL_CHECK_JOB, data, {
        jobId: `check-${row.channelId}-${day}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: { age: 7 * 86_400 },
        removeOnFail: { age: 30 * 86_400 },
      });
    }
    return rows.length;
  }

  /**
   * One channel's daily check: Meta's `debug_token` for its token, and for WhatsApp the number's
   * quality and tier. A broken token flags the channel; an unreachable Graph API throws so BullMQ
   * retries.
   */
  async check(tenantId: string, channelId: string): Promise<ChannelCheckOutcome> {
    const [channel] = await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .select({
          type: channels.type,
          status: channels.status,
          externalId: channels.externalId,
          meta: channels.externalMeta,
          credentials: channels.credentialsEnc,
        })
        .from(channels)
        .where(eq(channels.id, channelId))
        .limit(1),
    );
    if (!channel) return { status: 'skipped', reason: 'missing' };
    if (channel.status === 'disconnected') return { status: 'skipped', reason: 'disconnected' };

    const type = channel.type;
    const token =
      type === 'whatsapp'
        ? openWhatsappCredentials(this.box, channel.credentials).accessToken
        : openPageCredentials(this.box, channel.credentials).pageAccessToken;

    const health = await debugToken(this.graph, {
      appId: this.env.META_APP_ID,
      appSecret: this.env.META_APP_SECRET,
      token,
    });
    const checkedAt = new Date();
    await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .update(channels)
        .set({ tokenCheckedAt: checkedAt, tokenExpiresAt: health.expiresAt })
        .where(eq(channels.id, channelId)),
    );

    const problem = tokenProblem(type, health);
    if (problem) {
      const notified = await this.flag(tenantId, channelId, problem);
      return { status: 'flagged', reason: problem, notified };
    }

    if (type === 'whatsapp') {
      const meta = channel.meta as WhatsappChannelMeta;
      try {
        const details = await getPhoneNumberDetails(this.graph, token, channel.externalId);
        const next: WhatsappChannelMeta = {
          ...meta,
          quality: details.quality,
          tier: details.tier,
          displayNumber: details.displayNumber ?? meta.displayNumber,
          verifiedName: details.verifiedName ?? meta.verifiedName,
        };
        await this.db.withTenant(tenantId, null, (tx) =>
          tx.update(channels).set({ externalMeta: next }).where(eq(channels.id, channelId)),
        );
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        if (toChannelSendError(error).error.channelState !== 'needs_attention') throw error;
        const reason = sendFailureReason(error.code);
        const notified = await this.flag(tenantId, channelId, reason);
        return { status: 'flagged', reason, notified };
      }
    }
    return { status: 'ok', expiresAt: health.expiresAt?.toISOString() ?? null };
  }

  /**
   * Moves a connected channel to `needs_attention` with its reason. Only the first failure
   * changes the row, so Owners and Admins are told once (returns false when it was already
   * flagged or is not connected).
   */
  async flag(tenantId: string, channelId: string, reason: ChannelStatusReason): Promise<boolean> {
    // Owners and Admins (whoever manages channels), each as their switches allow (M1-29).
    const everyone = await this.notifications.recipients(tenantId);
    const type = 'channel_needs_attention' as const;
    const recipients = this.notifications.select(everyone, type, 'inApp');
    const emailTo = this.notifications.select(everyone, type, 'email');
    const pushTo = this.notifications.select(everyone, type, 'push');
    const [tenant] = await this.db.platform
      .select({ name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    const result = await this.db.withTenant(tenantId, null, async (tx) => {
      const [changed] = await tx
        .update(channels)
        .set({ status: 'needs_attention', statusReason: reason, updatedAt: new Date() })
        .where(and(eq(channels.id, channelId), eq(channels.status, 'connected')))
        .returning({ name: channels.name, type: channels.type });
      if (!changed) return null;
      const created =
        recipients.length === 0
          ? []
          : await tx
              .insert(notifications)
              .values(
                recipients.map((r) => ({
                  tenantId,
                  membershipId: r.membershipId,
                  type: 'channel_needs_attention',
                  data: { channelId, channelName: changed.name, channelType: changed.type, reason },
                })),
              )
              .returning({ id: notifications.id, membershipId: notifications.membershipId });
      await tx.insert(auditLogs).values({
        tenantId,
        actorType: 'system',
        actorId: null,
        action: 'channel.needs_attention',
        targetType: 'channel',
        targetId: channelId,
        metadata: { reason, channelType: changed.type },
      });
      return { channel: changed, created };
    });
    if (!result) return false;

    this.logger.warn({ tenantId, channelId, reason }, 'Channel needs attention');
    await this.events.publish({
      type: 'channel.health',
      tenantId,
      channelId,
      status: 'needs_attention',
    });
    for (const n of result.created) {
      await this.events.publish({
        type: 'notification.created',
        tenantId,
        conversationId: null,
        membershipId: n.membershipId,
        notificationId: n.id,
        notificationType: 'channel_needs_attention',
      });
    }
    await this.notifications.queuePush(
      tenantId,
      pushTo.map((r) => r.membershipId),
      type,
      { channelId, channelName: result.channel.name, channelType: result.channel.type, reason },
    );
    const email = channelNeedsAttention({
      workspaceName: tenant?.name ?? 'your workspace',
      channelName: result.channel.name,
      problem: PROBLEM_TEXT[reason],
      link: new URL('/settings/channels', this.env.APP_URL).toString(),
    });
    for (const r of emailTo) {
      const job: EmailJob = {
        template: email.template,
        to: r.email,
        subject: email.subject,
        text: email.text,
        html: email.html,
      };
      try {
        await this.emailQueue.add(EMAIL_SEND_JOB, job, {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: { age: 86_400 },
        });
      } catch (error) {
        // The in-app notification already exists; a lost email is logged, not retried here.
        this.logger.warn(
          { tenantId, channelId, err: (error as Error).message },
          'Could not queue the channel email',
        );
      }
    }
    return true;
  }
}
