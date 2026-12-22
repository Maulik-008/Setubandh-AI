import { ADMIN_ROLES, ADMIN_STATUSES, type AdminRole, type AdminStatus } from '@setubandh/shared';
import { bigint, check, index, inet, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { citext, id, oneOf, timestamps } from './columns';

// Platform scope (requirements §5.3, plan §6): the admin login realm (M1-30). No RLS: only the
// platform-admin module reads these, and never a tenant.

export const platformAdmins = pgTable(
  'platform_admins',
  {
    id: id(),
    email: citext('email').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').$type<AdminRole>().notNull(),
    /** Sealed with ENCRYPTION_KEY. Not null: an admin without TOTP cannot exist (FR-ADM-17). */
    totpSecretEnc: text('totp_secret_enc').notNull(),
    /** Last accepted TOTP time step: a code is never accepted twice. */
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    status: text('status').$type<AdminStatus>().notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    ...timestamps,
  },
  () => [
    check('platform_admins_role_check', oneOf('role', ADMIN_ROLES)),
    check('platform_admins_status_check', oneOf('status', ADMIN_STATUSES)),
  ],
);

/** One row per admin sign-in; the refresh token rotates in place, capped at 12 hours. */
export const platformAdminSessions = pgTable(
  'platform_admin_sessions',
  {
    id: id(),
    adminId: uuid('admin_id')
      .notNull()
      .references(() => platformAdmins.id, { onDelete: 'cascade' }),
    /** HMAC-SHA256 of the refresh token (JWT_REFRESH_SECRET); the token itself is never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ip: inet('ip'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('platform_admin_sessions_admin_idx').on(t.adminId)],
);
