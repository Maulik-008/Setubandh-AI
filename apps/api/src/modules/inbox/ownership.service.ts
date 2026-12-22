import { Injectable, Logger } from '@nestjs/common';
import { AppError, type ConversationListItem } from '@setubandh/shared';
import { AppEventsPublisher } from '../../core/valkey';
import { NotificationsService } from '../notifications';
import { MembershipService } from '../tenancy';
import { ConversationsRepository, type InboxViewer } from './conversations.repository';
import { ConversationsService } from './conversations.service';
import {
  isUniqueViolation,
  OwnershipRepository,
  type OwnershipResult,
} from './ownership.repository';

const FORMER_MEMBER = 'Former member';

export const REOPEN_CONFLICT_MESSAGE =
  'This customer already has an open conversation on this channel. Open that one instead.';
export const ASSIGNEE_INVALID_MESSAGE = 'Choose an active member of this workspace.';

/**
 * Assign, unassign, resolve and reopen (M1-23; FR-INBOX-40, 41, plan §3). Owners and Admins
 * assign anyone; Agents only themselves, and unassign only themselves. Each change writes a
 * system event in the thread; assigning someone else notifies them. Logs carry ids only.
 */
@Injectable()
export class OwnershipService {
  private readonly logger = new Logger(OwnershipService.name);

  constructor(
    private readonly repo: OwnershipRepository,
    private readonly conversationsRepo: ConversationsRepository,
    private readonly conversations: ConversationsService,
    private readonly memberships: MembershipService,
    private readonly events: AppEventsPublisher,
    private readonly notifications: NotificationsService,
  ) {}

  async assign(
    viewer: InboxViewer,
    conversationId: string,
    target: string | null,
  ): Promise<ConversationListItem> {
    const current = await this.conversationsRepo.findOne(viewer, conversationId);
    if (!current) throw new AppError('NOT_FOUND');
    const assignAny = viewer.permissions.includes('inbox.assign_any');
    if (target !== null && target !== viewer.membershipId && !assignAny) {
      // Agents assign to themselves only (plan §3).
      throw new AppError('FORBIDDEN', { details: { permission: 'inbox.assign_any' } });
    }
    let assigneeName: string | null = null;
    // Assigning someone else notifies them, as their switches allow (M1-29).
    let delivery = { inApp: [] as string[], push: [] as string[] };
    if (target !== null) {
      const [member] = await this.memberships.activeMembers(viewer.tenantId, [target]);
      if (!member || !member.permissions.includes('inbox.reply')) {
        throw new AppError('VALIDATION_FAILED', {
          details: { fields: { membershipId: ASSIGNEE_INVALID_MESSAGE } },
        });
      }
      assigneeName = member.name;
      if (target !== viewer.membershipId)
        delivery = this.notifications.deliveries([member], 'assigned');
    }
    const names = await this.memberships.names(viewer.tenantId, [
      viewer.membershipId,
      ...(current.assigneeMembershipId ? [current.assigneeMembershipId] : []),
    ]);
    const actorName = names.get(viewer.membershipId) ?? FORMER_MEMBER;

    const result = await this.repo.change(viewer, conversationId, (state) => {
      if (state.assigneeMembershipId !== current.assigneeMembershipId) {
        throw new AppError('CONFLICT'); // someone changed it since we read it
      }
      if (state.assigneeMembershipId === target) return null;
      if (target === null) {
        if (state.assigneeMembershipId !== viewer.membershipId && !assignAny) {
          throw new AppError('FORBIDDEN', { details: { permission: 'inbox.assign_any' } });
        }
        const previous = state.assigneeMembershipId!;
        return {
          assigneeMembershipId: null,
          event: {
            type: 'system',
            event: 'unassigned',
            actorName,
            assigneeName: names.get(previous) ?? FORMER_MEMBER,
          },
        };
      }
      return {
        assigneeMembershipId: target,
        event: { type: 'system', event: 'assigned', actorName, assigneeName },
        notify: !delivery.inApp.includes(target)
          ? undefined
          : {
              membershipId: target,
              data: {
                conversationId,
                actorMembershipId: viewer.membershipId,
                actorName,
                contactName: current.contactName,
              },
            },
      };
    });
    await this.announce(viewer, conversationId, result, target);
    if (result.found && result.changed && target !== null) {
      await this.notifications.queuePush(viewer.tenantId, delivery.push, 'assigned', {
        conversationId,
        actorName,
        contactName: current.contactName ?? undefined,
        channelType: current.channelType,
      });
    }
    return this.conversations.get(viewer, conversationId);
  }

  async setStatus(
    viewer: InboxViewer,
    conversationId: string,
    status: 'open' | 'resolved',
  ): Promise<ConversationListItem> {
    const names = await this.memberships.names(viewer.tenantId, [viewer.membershipId]);
    const actorName = names.get(viewer.membershipId) ?? FORMER_MEMBER;
    let result: OwnershipResult;
    try {
      result = await this.repo.change(viewer, conversationId, (state) =>
        state.status === status
          ? null
          : {
              status,
              event: {
                type: 'system',
                event: status === 'resolved' ? 'resolved' : 'reopened',
                actorName,
                assigneeName: null,
              },
            },
      );
    } catch (error) {
      if (isUniqueViolation(error, 'conversations_one_unresolved_unique')) {
        throw new AppError('CONFLICT', { message: REOPEN_CONFLICT_MESSAGE });
      }
      throw error;
    }
    await this.announce(viewer, conversationId, result);
    return this.conversations.get(viewer, conversationId);
  }

  /** After the commit: every open inbox refreshes; the old audience too when the owner changed. */
  private async announce(
    viewer: InboxViewer,
    conversationId: string,
    result: OwnershipResult,
    target?: string | null,
  ): Promise<void> {
    if (!result.found) throw new AppError('NOT_FOUND');
    if (!result.changed) return;
    const reassigned = target !== undefined;
    this.logger.log(
      { tenantId: viewer.tenantId, conversationId, change: reassigned ? 'assignee' : 'status' },
      'Conversation ownership changed',
    );
    await this.events.publish({
      type: 'conversation.changed',
      tenantId: viewer.tenantId,
      conversationId,
      ...(reassigned ? { previousAssigneeMembershipId: result.before.assigneeMembershipId } : {}),
    });
    if (result.notificationId && target) {
      await this.events.publish({
        type: 'notification.created',
        tenantId: viewer.tenantId,
        conversationId,
        membershipId: target,
        notificationId: result.notificationId,
        notificationType: 'assigned',
      });
    }
  }
}
