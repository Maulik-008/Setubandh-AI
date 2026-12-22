import { z } from './zod';
import type { MembershipRole } from './enums';
import type { Permission } from './permissions';

/**
 * Notifications (M1-29, plan §4.5). Each event reaches a member through the delivery channels the
 * plan marks for it; a member can turn any one of them off without touching the others.
 */
export const NOTIFICATION_TYPES = [
  'new_conversation',
  'assigned_message',
  'assigned',
  'mention',
  'channel_needs_attention',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['inApp', 'sound', 'push', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** The cells of the plan's table. A channel missing here cannot be turned on for that event. */
export const NOTIFICATION_EVENT_CHANNELS: Readonly<
  Record<NotificationType, readonly NotificationChannel[]>
> = {
  new_conversation: ['inApp', 'sound', 'push'],
  assigned_message: ['inApp', 'sound', 'push'],
  assigned: ['inApp', 'push'],
  mention: ['inApp', 'push'],
  channel_needs_attention: ['inApp', 'push', 'email'],
};

/**
 * Which events a member can receive at all. A new unassigned conversation goes to whoever can see
 * unassigned conversations; channel problems go to whoever manages channels (Owners and Admins).
 */
export function notificationEventsFor(permissions: readonly Permission[]): NotificationType[] {
  return NOTIFICATION_TYPES.filter((event) => {
    if (event === 'new_conversation') {
      return (
        permissions.includes('inbox.view_unassigned') || permissions.includes('inbox.view_all')
      );
    }
    if (event === 'channel_needs_attention') return permissions.includes('channels.manage');
    return true;
  });
}

/**
 * The default for one cell. New conversations are on for Owners and Admins and opt-in for others,
 * and their browser push is always opt-in (a busy inbox would ring every device). Everything else
 * the plan marks is on.
 */
export function defaultNotificationPreference(
  role: MembershipRole,
  event: NotificationType,
  channel: NotificationChannel,
): boolean {
  if (!NOTIFICATION_EVENT_CHANNELS[event].includes(channel)) return false;
  if (event === 'new_conversation') {
    if (channel === 'push') return false;
    return role === 'owner' || role === 'admin';
  }
  return true;
}

/** What is stored: only the cells a member changed from the default. */
export const notificationPreferenceOverridesSchema = z.partialRecord(
  z.enum(NOTIFICATION_TYPES),
  z.partialRecord(z.enum(NOTIFICATION_CHANNELS), z.boolean()),
);
export type NotificationPreferenceOverrides = z.infer<typeof notificationPreferenceOverridesSchema>;

/** Reads a stored value; anything unreadable counts as no overrides. */
export function parseNotificationOverrides(value: unknown): NotificationPreferenceOverrides {
  const parsed = notificationPreferenceOverridesSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/**
 * Whether one event reaches a member on one channel. Sound plays with the in-app notification, so
 * it is off whenever in-app is off.
 */
export function notificationEnabled(
  role: MembershipRole,
  overrides: NotificationPreferenceOverrides,
  event: NotificationType,
  channel: NotificationChannel,
): boolean {
  if (!NOTIFICATION_EVENT_CHANNELS[event].includes(channel)) return false;
  if (channel === 'sound' && !notificationEnabled(role, overrides, event, 'inApp')) return false;
  return overrides[event]?.[channel] ?? defaultNotificationPreference(role, event, channel);
}

export const notificationPreferenceRowSchema = z.object({
  event: z.enum(NOTIFICATION_TYPES),
  /** One entry per channel the event has; channels it does not have are left out. */
  channels: z.partialRecord(z.enum(NOTIFICATION_CHANNELS), z.boolean()),
});
export type NotificationPreferenceRow = z.infer<typeof notificationPreferenceRowSchema>;

/** The full matrix for a member, events they cannot receive left out. */
export function resolveNotificationPreferences(
  role: MembershipRole,
  permissions: readonly Permission[],
  overrides: NotificationPreferenceOverrides,
): NotificationPreferenceRow[] {
  return notificationEventsFor(permissions).map((event) => ({
    event,
    channels: Object.fromEntries(
      NOTIFICATION_EVENT_CHANNELS[event].map((channel) => [
        channel,
        // The stored switch, not the effective one: sound shows its own switch even when in-app is off.
        overrides[event]?.[channel] ?? defaultNotificationPreference(role, event, channel),
      ]),
    ),
  }));
}

export const notificationPreferencesResponseSchema = z.object({
  preferences: z.array(notificationPreferenceRowSchema),
  push: z.object({
    /** The server's VAPID public key (base64url), or null when browser push is not set up. */
    publicKey: z.string().nullable(),
  }),
});
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;

/** One switch at a time. A channel the event does not have is refused. */
export const updateNotificationPreferenceSchema = z
  .object({
    event: z.enum(NOTIFICATION_TYPES),
    channel: z.enum(NOTIFICATION_CHANNELS),
    enabled: z.boolean(),
  })
  .strict()
  .refine((v) => NOTIFICATION_EVENT_CHANNELS[v.event].includes(v.channel), {
    path: ['channel'],
    message: 'This notification is not sent this way.',
  });
export type UpdateNotificationPreference = z.infer<typeof updateNotificationPreferenceSchema>;

// ---------------------------------------------------------------------------------------------
// The notification centre
// ---------------------------------------------------------------------------------------------

export const NOTIFICATION_PAGE_SIZE = 20;

/** Display data per type. Ids and short names only; the mention excerpt stays inside the app. */
export const notificationDataSchema = z.object({
  conversationId: z.uuid().optional(),
  contactName: z.string().optional(),
  channelType: z.string().optional(),
  authorName: z.string().optional(),
  actorName: z.string().optional(),
  excerpt: z.string().optional(),
  channelId: z.uuid().optional(),
  channelName: z.string().optional(),
  reason: z.string().optional(),
});
export type NotificationData = z.infer<typeof notificationDataSchema>;

export const notificationItemSchema = z.object({
  id: z.uuid(),
  type: z.enum(NOTIFICATION_TYPES),
  data: notificationDataSchema,
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type NotificationItem = z.infer<typeof notificationItemSchema>;

export const notificationListQuerySchema = z
  .object({ cursor: z.string().min(1).max(200).optional() })
  .strict();

export const notificationListSchema = z.object({
  items: z.array(notificationItemSchema),
  unreadCount: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type NotificationList = z.infer<typeof notificationListSchema>;

export const markNotificationsReadSchema = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(100) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export type MarkNotificationsRead = z.infer<typeof markNotificationsReadSchema>;

// ---------------------------------------------------------------------------------------------
// Browser push
// ---------------------------------------------------------------------------------------------

const base64url = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+={0,2}$/, 'Must be base64url.');

/** A PushSubscription as the browser serialises it (`subscription.toJSON()`). */
export const pushSubscriptionSchema = z
  .object({
    endpoint: z.url({ protocol: /^https$/ }).max(2048),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: base64url, auth: base64url }).strict(),
  })
  .strict();
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const deletePushSubscriptionSchema = z
  .object({ endpoint: z.url({ protocol: /^https$/ }).max(2048) })
  .strict();

/**
 * What the service worker receives. Never message or note text: a lock screen is public.
 */
export const pushPayloadSchema = z.object({
  title: z.string().max(120),
  body: z.string().max(200),
  /** Same tag replaces the earlier notification (one per conversation or channel). */
  tag: z.string().max(100),
  /** App path to open on click, always same-origin. */
  url: z.string().startsWith('/').max(300),
});
export type PushPayload = z.infer<typeof pushPayloadSchema>;

const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

/** The app path a notification opens, in its own workspace. */
export function notificationPath(
  tenantId: string,
  type: NotificationType,
  data: NotificationData,
): string {
  const workspace = `workspace=${encodeURIComponent(tenantId)}`;
  if (type === 'channel_needs_attention') return `/settings/channels?${workspace}`;
  return data.conversationId
    ? `/inbox/${encodeURIComponent(data.conversationId)}?${workspace}`
    : `/inbox?${workspace}`;
}

/**
 * The push for one notification: what happened and to whom, never what anyone wrote (a lock
 * screen is public). One tag per conversation or channel, so a newer push replaces an older one.
 */
export function pushPayloadFor(
  tenantId: string,
  type: NotificationType,
  data: NotificationData,
): PushPayload {
  const contact = data.contactName?.trim() || 'A customer';
  const on = data.channelType ? ` on ${CHANNEL_NAMES[data.channelType] ?? data.channelType}` : '';
  const url = notificationPath(tenantId, type, data);
  const tag = data.conversationId
    ? `conversation-${data.conversationId}`
    : `channel-${data.channelId ?? 'any'}`;
  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  switch (type) {
    case 'new_conversation':
      return { title: 'New conversation', body: cut(`${contact}${on}`, 200), tag, url };
    case 'assigned_message':
      return {
        title: `New message from ${cut(contact, 80)}`,
        body: cut(`Assigned to you${on}`, 200),
        tag,
        url,
      };
    case 'assigned':
      return {
        title: 'Assigned to you',
        body: cut(`${data.actorName ?? 'A teammate'} assigned you ${contact}`, 200),
        tag,
        url,
      };
    case 'mention':
      return {
        title: 'You were mentioned',
        body: cut(`${data.authorName ?? 'A teammate'} mentioned you in a note`, 200),
        tag,
        url,
      };
    case 'channel_needs_attention':
      return {
        title: 'A channel needs attention',
        body: cut(
          `${data.channelName ?? 'A channel'} stopped working. Reconnect it in Settings.`,
          200,
        ),
        tag,
        url,
      };
  }
}

function base64urlBytes(value: string): number | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  const clean = value.replace(/=+$/, '');
  if (clean.length % 4 === 1) return null;
  return Math.floor((clean.length * 3) / 4);
}

/**
 * Whether the server's VAPID keys are a real P-256 pair: a 65-byte uncompressed public key and a
 * 32-byte private key, base64url. Placeholders (local `.env`, CI) mean browser push is off.
 */
export function vapidKeysUsable(publicKey: string, privateKey: string): boolean {
  return (
    base64urlBytes(publicKey) === 65 &&
    publicKey.startsWith('B') && // 0x04 prefix of an uncompressed point
    base64urlBytes(privateKey) === 32
  );
}
