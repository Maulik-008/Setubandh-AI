import { Inject, Injectable } from '@nestjs/common';
import { and, asc, cannedResponses, eq, isNull, or, sql, type Database } from '@setubandh/db';
import { uuidv7 } from 'uuidv7';
import { DATABASE } from '../../core/database';

export interface SavedReplyRow {
  id: string;
  ownerMembershipId: string | null;
  shortcut: string;
  body: string;
  updatedAt: Date;
}

/** Who is asking: a member of one workspace. */
export interface SavedReplyViewer {
  tenantId: string;
  userId: string;
  membershipId: string;
}

const COLUMNS = {
  id: cannedResponses.id,
  ownerMembershipId: cannedResponses.ownerMembershipId,
  shortcut: cannedResponses.shortcut,
  body: cannedResponses.body,
  updatedAt: cannedResponses.updatedAt,
};

/** The shared replies and this member's own: nobody else's personal replies. */
const visibleTo = (viewer: SavedReplyViewer) =>
  and(
    eq(cannedResponses.tenantId, viewer.tenantId),
    or(
      isNull(cannedResponses.ownerMembershipId),
      eq(cannedResponses.ownerMembershipId, viewer.membershipId),
    ),
  );

/** Thrown when a shortcut is already used in the same scope. */
export class DuplicateShortcutError extends Error {}

/** Saved replies (M1-21, `canned_responses`). Tenant data: withTenant only (rule 1). */
@Injectable()
export class SavedRepliesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  list(viewer: SavedReplyViewer): Promise<SavedReplyRow[]> {
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select(COLUMNS)
        .from(cannedResponses)
        .where(visibleTo(viewer))
        .orderBy(asc(cannedResponses.shortcut), asc(cannedResponses.ownerMembershipId)),
    );
  }

  async find(viewer: SavedReplyViewer, id: string): Promise<SavedReplyRow | null> {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select(COLUMNS)
        .from(cannedResponses)
        .where(and(visibleTo(viewer), eq(cannedResponses.id, id))),
    );
    return row ?? null;
  }

  async create(
    viewer: SavedReplyViewer,
    input: { ownerMembershipId: string | null; shortcut: string; body: string },
  ): Promise<SavedReplyRow> {
    try {
      const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
        tx
          .insert(cannedResponses)
          .values({ id: uuidv7(), tenantId: viewer.tenantId, ...input })
          .returning(COLUMNS),
      );
      return row!;
    } catch (error) {
      throw duplicateOr(error);
    }
  }

  async update(
    viewer: SavedReplyViewer,
    id: string,
    changes: { shortcut?: string; body?: string },
  ): Promise<SavedReplyRow | null> {
    try {
      const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
        tx
          .update(cannedResponses)
          .set({ ...changes, updatedAt: sql`now()` })
          .where(and(visibleTo(viewer), eq(cannedResponses.id, id)))
          .returning(COLUMNS),
      );
      return row ?? null;
    } catch (error) {
      throw duplicateOr(error);
    }
  }

  async remove(viewer: SavedReplyViewer, id: string): Promise<boolean> {
    const rows = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .delete(cannedResponses)
        .where(and(visibleTo(viewer), eq(cannedResponses.id, id)))
        .returning({ id: cannedResponses.id }),
    );
    return rows.length > 0;
  }
}

/** Postgres unique_violation (23505) on the scope + shortcut constraint, through Drizzle's wrapper. */
function duplicateOr(error: unknown): unknown {
  const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
  return cause?.code === '23505' && cause.constraint === 'canned_responses_scope_shortcut_uq'
    ? new DuplicateShortcutError()
    : error;
}
