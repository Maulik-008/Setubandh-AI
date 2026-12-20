import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notifications,
  sql,
  type Database,
} from '@setubandh/db';
import { DATABASE } from '../../core/database';

export interface NotificationViewer {
  tenantId: string;
  userId: string;
  membershipId: string;
}

/** A member's own notifications (M1-29). Tenant data: withTenant only (rule 1). */
@Injectable()
export class NotificationsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * Newest first. The cursor is the last row's created_at as Postgres text (microseconds kept,
   * which a JS Date would drop) and its id.
   */
  page(viewer: NotificationViewer, limit: number, after?: { at: string; id: string }) {
    const mine = and(
      eq(notifications.tenantId, viewer.tenantId),
      eq(notifications.membershipId, viewer.membershipId),
    );
    return this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({
          id: notifications.id,
          type: notifications.type,
          data: notifications.data,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
          cursorAt: sql<string>`${notifications.createdAt}::text`,
        })
        .from(notifications)
        .where(
          after
            ? and(
                mine,
                sql`(${notifications.createdAt}, ${notifications.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`,
              )
            : mine,
        )
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(limit),
    );
  }

  async unreadCount(viewer: NotificationViewer): Promise<number> {
    const [row] = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .select({ n: count() })
        .from(notifications)
        .where(
          and(
            eq(notifications.tenantId, viewer.tenantId),
            eq(notifications.membershipId, viewer.membershipId),
            isNull(notifications.readAt),
          ),
        ),
    );
    return Number(row?.n ?? 0);
  }

  /** Marks the viewer's own unread rows; ids of anyone else's are ignored. */
  async markRead(viewer: NotificationViewer, ids: string[] | 'all'): Promise<number> {
    const rows = await this.db.withTenant(viewer.tenantId, viewer.userId, (tx) =>
      tx
        .update(notifications)
        .set({ readAt: sql`now()` })
        .where(
          and(
            eq(notifications.tenantId, viewer.tenantId),
            eq(notifications.membershipId, viewer.membershipId),
            isNull(notifications.readAt),
            ids === 'all' ? undefined : inArray(notifications.id, ids),
          ),
        )
        .returning({ id: notifications.id }),
    );
    return rows.length;
  }
}
