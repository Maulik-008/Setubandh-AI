import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  and,
  channels,
  contacts,
  conversations,
  eq,
  isNull,
  memberships,
  notifications,
  sql,
  tenants,
  users,
  type Database,
} from '@setubandh/db';
import {
  NOTIFICATIONS_PUSH_JOB,
  NOTIFICATIONS_QUEUE,
  notificationEnabled,
  notificationEventsFor,
  parseNotificationOverrides,
  permissionsFor,
  pushPayloadFor,
  type MembershipRole,
  type NotificationChannel,
  type NotificationData,
  type NotificationPreferenceOverrides,
  type NotificationsInboundJob,
  type NotificationsPushJob,
  type NotificationType,
  type Permission,
} from '@setubandh/shared';
import type { Queue } from 'bullmq';
import { DATABASE } from '../../core/database';
import { AppEvents } from '../../core/events';
import { PushService } from './push.service';

/** An active member, with what decides which notifications reach them and how. */
export interface Recipient {
  membershipId: string;
  email: string;
  role: MembershipRole;
  permissions: Permission[];
  overrides: NotificationPreferenceOverrides;
}

export type InboundNotificationOutcome =
  | { status: 'notified'; type: NotificationType; inApp: number; push: number }
  | { status: 'skipped'; reason: 'missing' | 'resolved' | 'nobody' };

/**
 * Notifications raised by the worker (M1-29): customer messages (`assigned_message`,
 * `new_conversation`) and channel problems. Platform module: it reads memberships and users to
 * pick recipients, and writes the in-app rows through withTenant. Logs carry ids only (rule 7).
 */
@Injectable()
export class WorkerNotificationsService {
  private readonly logger = new Logger(WorkerNotificationsService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue,
    private readonly push: PushService,
    private readonly events: AppEvents,
  ) {}

  /** Every active member of a workspace, with their switches. */
  async recipients(tenantId: string): Promise<Recipient[]> {
    const rows = await this.db.platform
      .select({
        membershipId: memberships.id,
        email: users.email,
        role: memberships.role,
        overrides: memberships.notificationPreferences,
        agentsSeeAllConversations: tenants.agentsSeeAllConversations,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')));
    return rows.map((r) => ({
      membershipId: r.membershipId,
      email: r.email,
      role: r.role,
      permissions: permissionsFor(r.role, r),
      overrides: parseNotificationOverrides(r.overrides),
    }));
  }

  /** The recipients who get `type` on `channel`. */
  select(recipients: readonly Recipient[], type: NotificationType, channel: NotificationChannel) {
    return recipients.filter(
      (r) =>
        notificationEventsFor(r.permissions).includes(type) &&
        notificationEnabled(r.role, r.overrides, type, channel),
    );
  }

  /**
   * After the inbound pipeline committed a customer message: the assignee hears about it; a new
   * or reopened conversation nobody owns goes to everyone who can see unassigned conversations.
   */
  async onInbound(job: NotificationsInboundJob): Promise<InboundNotificationOutcome> {
    const [conversation] = await this.db.withTenant(job.tenantId, null, (tx) =>
      tx
        .select({
          assignee: conversations.assigneeMembershipId,
          status: conversations.status,
          contactName: contacts.name,
          channelType: channels.type,
        })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .innerJoin(channels, eq(channels.id, conversations.channelId))
        .where(eq(conversations.id, job.conversationId))
        .limit(1),
    );
    if (!conversation) return { status: 'skipped', reason: 'missing' };
    if (conversation.status === 'resolved') return { status: 'skipped', reason: 'resolved' };
    const data: NotificationData = {
      conversationId: job.conversationId,
      contactName: conversation.contactName ?? undefined,
      channelType: conversation.channelType,
    };
    const everyone = await this.recipients(job.tenantId);
    let type: NotificationType;
    let audience: Recipient[];
    if (conversation.assignee) {
      type = 'assigned_message';
      audience = everyone.filter((r) => r.membershipId === conversation.assignee);
    } else if (job.opened) {
      type = 'new_conversation';
      audience = everyone;
    } else {
      return { status: 'skipped', reason: 'nobody' };
    }
    const delivered = await this.deliver(job.tenantId, audience, type, data);
    if (delivered.inApp + delivered.push === 0) return { status: 'skipped', reason: 'nobody' };
    return { status: 'notified', type, ...delivered };
  }

  /**
   * Writes the in-app rows for those who want them, tells their open tabs, and queues a push for
   * those who want that. One unread `assigned_message` per conversation: a new message moves it
   * to the top instead of adding another row.
   */
  async deliver(
    tenantId: string,
    audience: readonly Recipient[],
    type: NotificationType,
    data: NotificationData,
  ): Promise<{ inApp: number; push: number }> {
    const inApp = this.select(audience, type, 'inApp');
    const push = this.push.enabled ? this.select(audience, type, 'push') : [];
    const created: { id: string; membershipId: string }[] = [];
    if (inApp.length > 0) {
      await this.db.withTenant(tenantId, null, async (tx) => {
        for (const r of inApp) {
          if (type === 'assigned_message' && data.conversationId) {
            const [bumped] = await tx
              .update(notifications)
              .set({ createdAt: sql`now()`, data })
              .where(
                and(
                  eq(notifications.membershipId, r.membershipId),
                  eq(notifications.type, type),
                  isNull(notifications.readAt),
                  sql`${notifications.data} ->> 'conversationId' = ${data.conversationId}`,
                ),
              )
              .returning({ id: notifications.id });
            if (bumped) {
              created.push({ id: bumped.id, membershipId: r.membershipId });
              continue;
            }
          }
          const [row] = await tx
            .insert(notifications)
            .values({ tenantId, membershipId: r.membershipId, type, data })
            .returning({ id: notifications.id });
          created.push({ id: row!.id, membershipId: r.membershipId });
        }
      });
    }
    for (const n of created) {
      await this.events.publish({
        type: 'notification.created',
        tenantId,
        conversationId: data.conversationId ?? null,
        membershipId: n.membershipId,
        notificationId: n.id,
        notificationType: type,
      });
    }
    await this.queuePush(
      tenantId,
      push.map((r) => r.membershipId),
      type,
      data,
    );
    return { inApp: created.length, push: push.length };
  }

  async queuePush(
    tenantId: string,
    membershipIds: readonly string[],
    type: NotificationType,
    data: NotificationData,
  ): Promise<void> {
    if (!this.push.enabled) return;
    const payload = pushPayloadFor(tenantId, type, data);
    for (const membershipId of membershipIds) {
      const job: NotificationsPushJob = { tenantId, membershipId, notificationType: type, payload };
      try {
        await this.queue.add(NOTIFICATIONS_PUSH_JOB, job, {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1_000 },
          removeOnComplete: true,
          removeOnFail: true,
        });
      } catch (error) {
        this.logger.warn(
          { tenantId, membershipId, type, err: (error as Error).message },
          'Could not queue a browser push',
        );
      }
    }
  }
}
