import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, notes, notifications, type Database } from '@setubandh/db';
import { uuidv7 } from 'uuidv7';
import { DATABASE } from '../../core/database';
import type { InboxViewer } from './conversations.repository';

/** The newest notes a thread shows; older ones are rare enough to leave to search (later). */
export const NOTES_LIMIT = 500;

export interface NoteRow {
  id: string;
  conversationId: string;
  authorMembershipId: string;
  body: string;
  mentions: string[];
  createdAt: Date;
}

const NOTE_COLUMNS = {
  id: notes.id,
  conversationId: notes.conversationId,
  authorMembershipId: notes.authorMembershipId,
  body: notes.body,
  mentions: notes.mentions,
  createdAt: notes.createdAt,
};

/** Notes and the notifications they raise (M1-21). Tenant data: withTenant only (rule 1). */
@Injectable()
export class NotesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Oldest first, the newest NOTES_LIMIT of them. */
  async list(viewer: InboxViewer, conversationId: string): Promise<NoteRow[]> {
    const rows = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select(NOTE_COLUMNS)
        .from(notes)
        .where(and(eq(notes.tenantId, viewer.tenantId), eq(notes.conversationId, conversationId)))
        .orderBy(desc(notes.createdAt), desc(notes.id))
        .limit(NOTES_LIMIT),
    );
    return rows.reverse();
  }

  /**
   * The note and one `mention` notification per mentioned member, in one transaction: a note is
   * never saved without its notifications, or the reverse.
   */
  async create(
    viewer: InboxViewer,
    input: {
      conversationId: string;
      body: string;
      mentions: string[];
      /** Who gets a notification (the mentions, less the author). */
      notify: string[];
      notification: (noteId: string) => Record<string, unknown>;
    },
  ): Promise<{ note: NoteRow; notified: { membershipId: string; notificationId: string }[] }> {
    return this.db.withTenant(viewer.tenantId, viewer.userId, async (tx) => {
      const [note] = await tx
        .insert(notes)
        .values({
          id: uuidv7(),
          tenantId: viewer.tenantId,
          conversationId: input.conversationId,
          authorMembershipId: viewer.membershipId,
          body: input.body,
          mentions: input.mentions,
        })
        .returning(NOTE_COLUMNS);
      const notified = input.notify.map((membershipId) => ({
        membershipId,
        notificationId: uuidv7(),
      }));
      if (notified.length > 0) {
        await tx.insert(notifications).values(
          notified.map((n) => ({
            id: n.notificationId,
            tenantId: viewer.tenantId,
            membershipId: n.membershipId,
            type: 'mention',
            data: input.notification(note!.id),
          })),
        );
      }
      return { note: note!, notified };
    });
  }

  /** For tests and the notification centre later: a member's notifications, newest first. */
  forMember(tenantId: string, membershipId: string) {
    return this.db.withTenant(tenantId, null, (tx) =>
      tx
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.tenantId, tenantId), eq(notifications.membershipId, membershipId)),
        )
        .orderBy(asc(notifications.createdAt)),
    );
  }
}
