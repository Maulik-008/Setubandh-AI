import { Inject, Injectable } from '@nestjs/common';
import {
  emailTokens,
  inviteCodes,
  memberships,
  refreshTokens,
  securityEvents,
  systemSettings,
  tenants,
  users,
  type Database,
  type EmailTokenPurpose,
  type SecurityEventType,
  and,
  eq,
  gt,
  isNull,
  lt,
  or,
  sql,
} from '@setubandh/db';
import { LEGAL_VERSION, SIGNUP_MODES, type SignupMode } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

export interface RequestMeta {
  ip: string;
  userAgent: string | undefined;
}

/** Platform-scope persistence for accounts and sessions (requirements §11.2; no RLS). */
@Injectable()
export class AuthRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  findUserByEmail(email: string) {
    return this.db.platform.query.users.findFirst({ where: eq(users.email, email) });
  }

  findUserById(id: string) {
    return this.db.platform.query.users.findFirst({ where: eq(users.id, id) });
  }

  /** `invite_code` unless an admin opened signup (plan §4.1; the migration seeds the row). */
  async signupMode(): Promise<SignupMode> {
    const [row] = await this.db.platform
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, 'signup_mode'))
      .limit(1);
    return SIGNUP_MODES.find((m) => m === row?.value) ?? 'invite_code';
  }

  /** The code exists, is not revoked or expired, and has a use left. */
  async inviteCodeUsable(codeHash: string, now: Date): Promise<boolean> {
    const [row] = await this.db.platform
      .select({ id: inviteCodes.id })
      .from(inviteCodes)
      .where(usableCode(codeHash, now))
      .limit(1);
    return row !== undefined;
  }

  /**
   * User + first workspace + Owner membership, atomically. With `inviteCodeHash`, one use of the
   * code is taken in the same transaction: when the last use went to someone else, nothing is
   * created and `null` is returned (M1-31).
   */
  createAccount(input: {
    name: string;
    email: string;
    passwordHash: string;
    workspace: { name: string; slug: string; timezone: string; country: string; currency: string };
    inviteCodeHash?: string;
    now: Date;
  }) {
    return this.db.platform.transaction(async (tx) => {
      if (input.inviteCodeHash) {
        const [used] = await tx
          .update(inviteCodes)
          .set({ usedCount: sql`${inviteCodes.usedCount} + 1`, updatedAt: input.now })
          .where(usableCode(input.inviteCodeHash, input.now))
          .returning({ id: inviteCodes.id });
        if (!used) return null;
      }
      const [user] = await tx
        .insert(users)
        .values({
          name: input.name,
          email: input.email,
          passwordHash: input.passwordHash,
          // The signup schema refuses a request without consent (M1-32).
          termsVersion: LEGAL_VERSION,
          termsAcceptedAt: input.now,
        })
        .returning();
      const [tenant] = await tx
        .insert(tenants)
        .values({
          ...input.workspace,
          status: 'trialing',
          planId: sql`(select id from plans where code = 'beta')`,
          termsVersion: LEGAL_VERSION,
          termsAcceptedAt: input.now,
          termsAcceptedBy: user!.id,
        })
        .returning({ id: tenants.id });
      await tx
        .insert(memberships)
        .values({ userId: user!.id, tenantId: tenant!.id, role: 'owner' });
      return { user: user!, tenantId: tenant!.id };
    });
  }

  async markEmailVerified(userId: string, at: Date): Promise<void> {
    await this.db.platform.update(users).set({ emailVerifiedAt: at }).where(eq(users.id, userId));
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.db.platform.update(users).set({ passwordHash }).where(eq(users.id, userId));
  }

  async recordLogin(userId: string, at: Date): Promise<void> {
    await this.db.platform.update(users).set({ lastLoginAt: at }).where(eq(users.id, userId));
  }

  // --- refresh tokens -------------------------------------------------------------------------

  async insertRefreshToken(row: typeof refreshTokens.$inferInsert): Promise<void> {
    await this.db.platform.insert(refreshTokens).values(row);
  }

  findRefreshToken(tokenHash: string) {
    return this.db.platform.query.refreshTokens.findFirst({
      where: eq(refreshTokens.tokenHash, tokenHash),
    });
  }

  /** Mark a token as rotated, only if nobody rotated or revoked it first (race-safe). */
  async markReplaced(id: string, at: Date): Promise<boolean> {
    const rows = await this.db.platform
      .update(refreshTokens)
      .set({ replacedAt: at })
      .where(
        and(
          eq(refreshTokens.id, id),
          isNull(refreshTokens.replacedAt),
          isNull(refreshTokens.revokedAt),
        ),
      )
      .returning({ id: refreshTokens.id });
    return rows.length === 1;
  }

  async revokeFamily(userId: string, familyId: string, at: Date): Promise<void> {
    await this.db.platform
      .update(refreshTokens)
      .set({ revokedAt: at })
      .where(
        and(
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }

  async revokeAllForUser(userId: string, at: Date): Promise<void> {
    await this.db.platform
      .update(refreshTokens)
      .set({ revokedAt: at })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  }

  // --- email tokens ---------------------------------------------------------------------------

  async insertEmailToken(row: typeof emailTokens.$inferInsert): Promise<void> {
    await this.db.platform.insert(emailTokens).values(row);
  }

  /** Consume a valid, unused, unexpired link token; returns its user id or null. Single use. */
  async consumeEmailToken(
    tokenHash: string,
    purpose: EmailTokenPurpose,
    now: Date,
  ): Promise<string | null> {
    const rows = await this.db.platform
      .update(emailTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailTokens.tokenHash, tokenHash),
          eq(emailTokens.purpose, purpose),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, now),
        ),
      )
      .returning({ userId: emailTokens.userId });
    return rows[0]?.userId ?? null;
  }

  // --- security events ------------------------------------------------------------------------

  async recordSecurityEvent(
    type: SecurityEventType,
    userId: string | null,
    meta: RequestMeta,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.db.platform
      .insert(securityEvents)
      .values({ type, userId, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 500), metadata });
  }
}

const usableCode = (codeHash: string, now: Date) =>
  and(
    eq(inviteCodes.codeHash, codeHash),
    isNull(inviteCodes.revokedAt),
    or(isNull(inviteCodes.expiresAt), gt(inviteCodes.expiresAt, now)),
    lt(inviteCodes.usedCount, inviteCodes.maxUses),
  );
