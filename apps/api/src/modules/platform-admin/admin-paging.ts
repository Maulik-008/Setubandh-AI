import { ADMIN_PAGE_SIZE, AppError, z } from '@setubandh/shared';
import { sql, type SQL } from '@setubandh/db';

// Keyset paging for Admin lite lists (M1-30): newest first, cursor = base64url of [time, id].

/** A keyset position: the row's time as Postgres text (microseconds kept) and its id. */
export interface Position {
  at: string;
  id: string;
}

/** Rows strictly after `after` in (time desc, id desc) order. */
export const before = (time: SQL, id: SQL, after?: Position) =>
  after ? sql`(${time}, ${id}) < (${after.at}::timestamptz, ${after.id}::uuid)` : undefined;

const cursorSchema = z.tuple([z.string().min(10).max(40), z.uuid()]);

export const encodeCursor = (p: Position) =>
  Buffer.from(JSON.stringify([p.at, p.id]), 'utf8').toString('base64url');

export function decodeCursor(cursor: string | undefined): Position | undefined {
  if (!cursor) return undefined;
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

/** One page plus the cursor of its last row when there is more. */
export function paged<R extends { cursorAt: string; id: string }>(rows: R[]) {
  const page = rows.slice(0, ADMIN_PAGE_SIZE);
  const last = page.at(-1);
  return {
    page,
    nextCursor:
      rows.length > ADMIN_PAGE_SIZE && last
        ? encodeCursor({ at: last.cursorAt, id: last.id })
        : null,
  };
}
