import { Inject, Injectable } from '@nestjs/common';
import { and, conversations, eq, messages, notifications, sql, type Database } from '@setubandh/db';
import type { ConversationStatus, NormalisedContent } from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';
import { DATABASE } from '../../core/database';
import { visibleTo, type InboxViewer } from './conversations.repository';

type SystemContent = Extract<NormalisedContent, { type: 'system' }>;

/** The conversation as an ownership change sees it, locked for the change. */
export interface OwnershipState {
  assigneeMembershipId: string | null;
  status: ConversationStatus;
}

/** What to write: the new values, the system event, and who to notify (never the actor). */
export interface OwnershipChange {
  assigneeMembershipId?: string | null;
  status?: 'open' | 'resolved';
  event: SystemContent;
  notify?: { membershipId: string; data: Record<string, unknown> };
}

export type OwnershipResult =
  | { found: false }
  | { found: true; changed: false; before: OwnershipState }
  | {
      found: true;
      changed: true;
      before: OwnershipState;
      notificationId: string | null;
    };

/** Postgres unique_violation (23505) on a named constraint, through Drizzle's wrapper. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
  return cause?.code === '23505' && cause.constraint === constraint;
}

/**
 * Assignment and status changes (M1-23). One transaction: lock the row (only if the viewer can
 * see it), let the caller decide, write the change, its system event and any notification.
 */
@Injectable()
export class OwnershipRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  change(
    viewer: InboxViewer,
    conversationId: string,
    decide: (state: OwnershipState) => OwnershipChange | null,
  ): Promise<OwnershipResult> {
    return this.db.withTenant(viewer.tenantId, viewer.userId, async (tx) => {
      const [row] = await tx
        .select({
          assigneeMembershipId: conversations.assigneeMembershipId,
          status: conversations.status,
          channelId: conversations.channelId,
        })
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), visibleTo(viewer)))
        .for('update')
        .limit(1);
      if (!row) return { found: false } as const;
      const before = { assigneeMembershipId: row.assigneeMembershipId, status: row.status };
      const change = decide(before);
      if (!change) return { found: true, changed: false, before } as const;

      const now = new Date();
      await tx
        .update(conversations)
        .set({
          ...(change.assigneeMembershipId !== undefined
            ? { assigneeMembershipId: change.assigneeMembershipId }
            : {}),
          ...(change.status
            ? { status: change.status, resolvedAt: change.status === 'resolved' ? now : null }
            : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(conversations.id, conversationId));
      await tx
        .insert(messages)
        .values(systemMessage(viewer, conversationId, row.channelId, change.event, now));
      let notificationId: string | null = null;
      if (change.notify) {
        notificationId = uuidv7();
        await tx.insert(notifications).values({
          id: notificationId,
          tenantId: viewer.tenantId,
          membershipId: change.notify.membershipId,
          type: 'assigned',
          data: change.notify.data,
        });
      }
      return { found: true, changed: true, before, notificationId } as const;
    });
  }
}

/** A system event as a message: shown in the thread, never sent, never in the preview. */
export function systemMessage(
  viewer: { tenantId: string; membershipId: string | null },
  conversationId: string,
  channelId: string,
  event: SystemContent,
  at: Date,
) {
  return {
    id: uuidv7(),
    tenantId: viewer.tenantId,
    conversationId,
    channelId,
    direction: 'out' as const,
    senderType: 'system' as const,
    senderMembershipId: viewer.membershipId,
    type: 'system',
    content: event,
    status: null,
    sentAt: at,
    createdAt: at,
    updatedAt: at,
  };
}
