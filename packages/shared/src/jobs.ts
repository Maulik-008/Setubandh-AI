import { CHANNEL_STATUSES } from './channels';
import { MESSAGE_STATUSES } from './enums';
import { NOTIFICATION_TYPES, pushPayloadSchema } from './notifications';
import { z } from './zod';

// Background job contracts shared by the API (producer) and the worker (consumer). The worker
// validates every job with these schemas before acting on it (rule 2).

/** Transactional email (M1-14): the API renders, the worker sends over SMTP with retries. */
export const EMAIL_QUEUE = 'email';
export const EMAIL_SEND_JOB = 'email.send';

export const EMAIL_TEMPLATES = [
  'verify_email',
  'reset_password',
  'invitation',
  'existing_account',
  'channel_needs_attention',
] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

export const emailJobSchema = z
  .object({
    template: z.enum(EMAIL_TEMPLATES),
    to: z.email(),
    subject: z.string().min(1).max(200),
    text: z.string().min(1),
    html: z.string().min(1),
  })
  .strict();
export type EmailJob = z.infer<typeof emailJobSchema>;

/**
 * Meta webhook events (M1-15): the ingress stores the delivery in `webhook_events` and queues
 * its id; the worker processes it (M1-18). The job id is the event id, so it is queued once.
 */
export const META_QUEUE = 'meta';
export const META_EVENT_JOB = 'meta.event';

export const metaEventJobSchema = z
  .object({
    webhookEventId: z.uuid(),
    /** Admin lite replay (M1-30): process again even if the event was processed before. */
    replay: z.boolean().optional(),
  })
  .strict();
export type MetaEventJob = z.infer<typeof metaEventJobSchema>;
/** Finished jobs are kept for a day, failed ones for a week, to look at (runbook meta-webhooks). */
export const META_EVENT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 24 * 3600, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};
/** Every 5 minutes: stored events whose processing job was lost, or failed a while ago. */
export const WEBHOOKS_SWEEP_JOB = 'platform.webhooks-sweep';
export const WEBHOOKS_SWEEP_CRON = '*/5 * * * *';

/**
 * Media download (M1-18): the worker copies a message's media out of the channel into object
 * storage before the channel's link expires. The job id is the attachment id.
 */
export const MEDIA_QUEUE = 'media';
export const MEDIA_DOWNLOAD_JOB = 'media.download';

export const mediaDownloadJobSchema = z
  .object({ tenantId: z.uuid(), attachmentId: z.uuid() })
  .strict();
export type MediaDownloadJob = z.infer<typeof mediaDownloadJobSchema>;

/**
 * Outbound messages (M1-21): the API stores the message as `queued`, the worker sends it through
 * the channel. The job id is the message id; the worker skips any message no longer queued, so a
 * repeated job never sends twice.
 */
export const OUTBOUND_QUEUE = 'outbound';
export const MESSAGE_SEND_JOB = 'message.send';
/** Every 5 minutes: outbound messages that still wait although their job is gone. */
export const OUTBOUND_SWEEP_JOB = 'platform.outbound-sweep';
export const OUTBOUND_SWEEP_CRON = '2-59/5 * * * *';

export const messageSendJobSchema = z
  .object({
    tenantId: z.uuid(),
    messageId: z.uuid(),
    messageCreatedAt: z.iso.datetime(),
    /**
     * Written by the worker once the channel accepted the message but the job is not finished, so
     * a retry of the job carries on from there and never sends the same message twice.
     */
    sent: z
      .object({
        externalId: z.string().min(1),
        /** The caption that follows a file on Messenger and Instagram went out, or was given up. */
        captionDone: z.boolean(),
        captionError: z.string().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type MessageSendJob = z.infer<typeof messageSendJobSchema>;

/**
 * Channel upkeep (M1-22): `templates.sync` fetches a WhatsApp channel's templates from its WABA
 * again, after Meta reports a template change. The job id is `templates-{channelId}`, so a burst of
 * updates runs one sync.
 */
export const CHANNELS_QUEUE = 'channels';
export const TEMPLATES_SYNC_JOB = 'templates.sync';

export const templatesSyncJobSchema = z
  .object({ tenantId: z.uuid(), channelId: z.uuid() })
  .strict();
export type TemplatesSyncJob = z.infer<typeof templatesSyncJobSchema>;

/**
 * Channel health (M1-26; requirements §10.9 `channels.health`): the daily job queues one check
 * per channel that is not disconnected. Both run on the worker's platform queue, the one place
 * allowed to read across workspaces (ids only). The check job id is
 * `check-{channelId}-{yyyy-mm-dd}`, so a day's check runs once even if the fan-out repeats.
 */
export const CHANNELS_HEALTH_JOB = 'platform.channels-health';
export const CHANNEL_CHECK_JOB = 'platform.channel-check';
/** Every day at 03:17 UTC (off the hour, outside Indian business hours). */
export const CHANNELS_HEALTH_CRON = '17 3 * * *';

export const channelsHealthJobSchema = z.object({}).strict();
export const channelCheckJobSchema = z.object({ tenantId: z.uuid(), channelId: z.uuid() }).strict();
export type ChannelCheckJob = z.infer<typeof channelCheckJobSchema>;

/** Largest media file the worker copies (WhatsApp's own limit for documents is 100 MB). */
export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Domain events (M1-18): published as JSON on this Valkey channel after the change commits.
 * Realtime (M1-19) fans them out; nothing may rely on receiving every one (no delivery guarantee).
 * They carry ids only, never message text (rule 7).
 */
export const APP_EVENTS_CHANNEL = 'app-events';

export const appEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('message.received'),
      tenantId: z.uuid(),
      conversationId: z.uuid(),
      messageId: z.uuid(),
    })
    .strict(),
  // The team stored a message (M1-21): other open inboxes and threads show it.
  z
    .object({
      type: z.literal('message.created'),
      tenantId: z.uuid(),
      conversationId: z.uuid(),
      messageId: z.uuid(),
    })
    .strict(),
  // An outbound message's delivery state moved (M1-21): queued, sent, delivered, read, failed.
  z
    .object({
      type: z.literal('message.status'),
      tenantId: z.uuid(),
      conversationId: z.uuid(),
      messageId: z.uuid(),
      status: z.enum(MESSAGE_STATUSES),
    })
    .strict(),
  // A teammate wrote a private note (M1-21): open threads show it.
  z
    .object({
      type: z.literal('note.created'),
      tenantId: z.uuid(),
      conversationId: z.uuid(),
      noteId: z.uuid(),
    })
    .strict(),
  // A member was notified, e.g. @mentioned in a note (M1-21). Goes to that member only. A channel
  // notification (M1-26) has no conversation.
  z
    .object({
      type: z.literal('notification.created'),
      tenantId: z.uuid(),
      conversationId: z.uuid().nullable(),
      membershipId: z.uuid(),
      notificationId: z.uuid(),
      notificationType: z.enum(NOTIFICATION_TYPES),
    })
    .strict(),
  // A channel's health changed (M1-26): every member's channel list refreshes.
  z
    .object({
      type: z.literal('channel.health'),
      tenantId: z.uuid(),
      channelId: z.uuid(),
      status: z.enum(CHANNEL_STATUSES),
    })
    .strict(),
  // A conversation changed without a new message, e.g. it was read (M1-20).
  z
    .object({
      type: z.literal('conversation.changed'),
      tenantId: z.uuid(),
      conversationId: z.uuid(),
      /**
       * Set when the assignee changed (M1-23): the old audience is told too, so the row leaves
       * the previous assignee's list and the Unassigned view at once. Null: it was unassigned.
       */
      previousAssigneeMembershipId: z.uuid().nullable().optional(),
    })
    .strict(),
]);
export type AppEvent = z.infer<typeof appEventSchema>;

/** Home's rollup (M1-28): every 5 minutes, one `metrics.home` job per live workspace. */
export const HOME_METRICS_FANOUT_JOB = 'platform.home-metrics';
export const HOME_METRICS_CRON = '*/5 * * * *';
export const HOME_METRICS_JOB = 'metrics.home';
export const homeMetricsJobSchema = z
  .object({ tenantId: z.uuid(), timezone: z.string().min(1).max(64) })
  .strict();
export type HomeMetricsJob = z.infer<typeof homeMetricsJobSchema>;

/**
 * Notifications (M1-29). `notifications.inbound` runs after the inbound pipeline commits a customer
 * message: it notifies the assignee (`assigned_message`), or, when the message opened or reopened an
 * unassigned conversation, the members who can see it (`new_conversation`). The job id is the
 * message id, so a redelivered webhook notifies once. `notifications.push` sends one browser push
 * to every device of one member; its payload never holds message or note text.
 */
export const NOTIFICATIONS_QUEUE = 'notifications';
export const NOTIFICATIONS_INBOUND_JOB = 'notifications.inbound';
export const NOTIFICATIONS_PUSH_JOB = 'notifications.push';

export const notificationsInboundJobSchema = z
  .object({
    tenantId: z.uuid(),
    conversationId: z.uuid(),
    messageId: z.uuid(),
    /** The message created the conversation or reopened a resolved one. */
    opened: z.boolean(),
  })
  .strict();
export type NotificationsInboundJob = z.infer<typeof notificationsInboundJobSchema>;

export const notificationsPushJobSchema = z
  .object({
    tenantId: z.uuid(),
    membershipId: z.uuid(),
    notificationType: z.enum(NOTIFICATION_TYPES),
    payload: pushPayloadSchema,
  })
  .strict();
export type NotificationsPushJob = z.infer<typeof notificationsPushJobSchema>;

/**
 * Meta data deletion (M1-32; requirements §5.5): the API stores the request and queues its id on
 * the platform queue; the worker deletes the person's contacts in every workspace. The job id is
 * `deletion-{requestId}`, and a completed request is skipped, so it runs once.
 */
export const DATA_DELETION_JOB = 'platform.data-deletion';
export const dataDeletionJobSchema = z.object({ requestId: z.uuid() }).strict();
export type DataDeletionJob = z.infer<typeof dataDeletionJobSchema>;

/**
 * History retention (M1-32; plan §6.2 `historyMonths`): daily, one `retention.tenant` job per
 * workspace deletes messages older than its plan allows. The job id carries the date.
 */
export const RETENTION_FANOUT_JOB = 'platform.retention';
/** Every day at 01:47 UTC (off the hour, outside Indian business hours). */
export const RETENTION_CRON = '47 1 * * *';
export const RETENTION_TENANT_JOB = 'retention.tenant';
export const retentionTenantJobSchema = z.object({ tenantId: z.uuid() }).strict();
export type RetentionTenantJob = z.infer<typeof retentionTenantJobSchema>;
