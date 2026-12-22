import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppError,
  NOTIFICATION_PAGE_SIZE,
  NOTIFICATION_TYPES,
  notificationDataSchema,
  notificationEnabled,
  pushPayloadFor,
  resolveNotificationPreferences,
  vapidKeysUsable,
  z,
  type MarkNotificationsRead,
  type MembershipRole,
  type NotificationData,
  type NotificationList,
  type NotificationPreferenceOverrides,
  type NotificationPreferencesResponse,
  type NotificationType,
  type Permission,
  type UpdateNotificationPreference,
} from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { MembershipService } from '../tenancy';
import { NotificationsRepository, type NotificationViewer } from './notifications.repository';
import { PUSH_QUEUE_TOKEN, type PushQueue } from './push.queue';

const cursorSchema = z.tuple([z.string().min(10).max(40), z.uuid()]);

function encodeCursor(at: string, id: string): string {
  return Buffer.from(JSON.stringify([at, id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { at: string; id: string } {
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    );
    if (parsed.success) return { at: parsed.data[0], id: parsed.data[1] };
  } catch {
    // fall through
  }
  throw new AppError('VALIDATION_FAILED', { details: { fields: { cursor: 'Invalid cursor.' } } });
}

/** Someone who may receive a notification, with what shapes it. */
export interface NotificationRecipient {
  membershipId: string;
  role: MembershipRole;
  notificationOverrides: NotificationPreferenceOverrides;
}

/**
 * The notification centre, per-member preferences and browser push (M1-29). Writers in other
 * modules ask `deliveries` who gets an event on which channel, write the in-app rows in their
 * own transaction, then call `queuePush` after the commit.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly publicKey: string | null;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly memberships: MembershipService,
    @Inject(PUSH_QUEUE_TOKEN) private readonly queue: PushQueue,
    @Inject(ENV) env: AppEnv,
  ) {
    this.publicKey = vapidKeysUsable(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY)
      ? env.VAPID_PUBLIC_KEY
      : null;
  }

  async list(viewer: NotificationViewer, cursor?: string): Promise<NotificationList> {
    const after = cursor ? decodeCursor(cursor) : undefined;
    const [rows, unreadCount] = await Promise.all([
      this.repo.page(viewer, NOTIFICATION_PAGE_SIZE + 1, after),
      this.repo.unreadCount(viewer),
    ]);
    const page = rows.slice(0, NOTIFICATION_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page
        .filter((r) => (NOTIFICATION_TYPES as readonly string[]).includes(r.type))
        .map((r) => ({
          id: r.id,
          type: r.type as NotificationType,
          data: notificationDataSchema.safeParse(pick(r.data)).data ?? {},
          readAt: r.readAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      unreadCount,
      nextCursor:
        rows.length > NOTIFICATION_PAGE_SIZE && last ? encodeCursor(last.cursorAt, last.id) : null,
    };
  }

  async markRead(
    viewer: NotificationViewer,
    body: MarkNotificationsRead,
  ): Promise<{ unreadCount: number }> {
    await this.repo.markRead(viewer, 'all' in body ? 'all' : body.ids);
    return { unreadCount: await this.repo.unreadCount(viewer) };
  }

  async preferences(member: {
    tenantId: string;
    membershipId: string;
    role: MembershipRole;
    permissions: readonly Permission[];
  }): Promise<NotificationPreferencesResponse> {
    const overrides = await this.memberships.notificationOverrides(
      member.tenantId,
      member.membershipId,
    );
    return this.toResponse(member, overrides);
  }

  async setPreference(
    member: {
      tenantId: string;
      membershipId: string;
      role: MembershipRole;
      permissions: readonly Permission[];
    },
    change: UpdateNotificationPreference,
  ): Promise<NotificationPreferencesResponse> {
    const overrides = await this.memberships.setNotificationPreference(
      member.tenantId,
      member.membershipId,
      change,
    );
    this.logger.log(
      { tenantId: member.tenantId, membershipId: member.membershipId, ...change },
      'Notification preference changed',
    );
    return this.toResponse(member, overrides);
  }

  /** Who gets one event in the app and who by browser push. */
  deliveries(
    recipients: readonly NotificationRecipient[],
    type: NotificationType,
  ): { inApp: string[]; push: string[] } {
    const on = (channel: 'inApp' | 'push') =>
      recipients
        .filter((r) => notificationEnabled(r.role, r.notificationOverrides, type, channel))
        .map((r) => r.membershipId);
    return { inApp: on('inApp'), push: this.publicKey ? on('push') : [] };
  }

  /** After the commit. A lost push is logged, never fails the request that raised it. */
  async queuePush(
    tenantId: string,
    membershipIds: readonly string[],
    type: NotificationType,
    data: NotificationData,
  ): Promise<void> {
    if (!this.publicKey || membershipIds.length === 0) return;
    const payload = pushPayloadFor(tenantId, type, data);
    for (const membershipId of membershipIds) {
      try {
        await this.queue.enqueue({ tenantId, membershipId, notificationType: type, payload });
      } catch (error) {
        this.logger.warn(
          { tenantId, membershipId, type, err: (error as Error).message },
          'Could not queue a browser push',
        );
      }
    }
  }

  private toResponse(
    member: { role: MembershipRole; permissions: readonly Permission[] },
    overrides: NotificationPreferenceOverrides,
  ): NotificationPreferencesResponse {
    return {
      preferences: resolveNotificationPreferences(member.role, member.permissions, overrides),
      push: { publicKey: this.publicKey },
    };
  }
}

/** Only the display fields the centre knows; anything else stored on the row stays server-side. */
function pick(data: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(notificationDataSchema.shape);
  return Object.fromEntries(
    Object.entries(data).filter(([k, v]) => keys.includes(k) && typeof v === 'string'),
  );
}
