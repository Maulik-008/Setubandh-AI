import { DATA_DELETION_STATUSES } from '@setubandh/shared';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { id, oneOf } from './columns';

// Platform scope (requirements §11.2): Meta data deletion requests (M1-32; §5.5, plan P10-02).
// One request can span workspaces, so there is no tenant_id and no RLS. Written by the webhooks
// module (API) and the worker's platform queue only.

type DataDeletionStatus = (typeof DATA_DELETION_STATUSES)[number];

export const dataDeletionRequests = pgTable(
  'data_deletion_requests',
  {
    id: id(),
    /** Shown to the person on the status page; 12 characters from the invite-code alphabet. */
    confirmationCode: text('confirmation_code').notNull().unique(),
    /** The app-scoped ID Meta sent. Cleared once processing completes; never logged (rule 7). */
    scopedId: text('scoped_id'),
    /** sha256 of the ID, kept so a repeated request finds its pending row. */
    scopedIdHash: text('scoped_id_hash').notNull(),
    status: text('status').$type<DataDeletionStatus>().notNull().default('pending'),
    contactsDeleted: integer('contacts_deleted').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    check('data_deletion_requests_status_check', oneOf('status', DATA_DELETION_STATUSES)),
    check(
      'data_deletion_requests_completed_check',
      sql`(status = 'completed') = (completed_at IS NOT NULL) AND (status = 'pending' OR scoped_id IS NULL)`,
    ),
    index('data_deletion_requests_status_idx').on(t.status, t.createdAt),
    index('data_deletion_requests_hash_idx').on(t.scopedIdHash),
  ],
);
