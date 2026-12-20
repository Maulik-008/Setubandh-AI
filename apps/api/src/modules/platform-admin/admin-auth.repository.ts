import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  eq,
  gt,
  isNull,
  lt,
  or,
  platformAdmins,
  platformAdminSessions,
  type Database,
} from '@setubandh/db';
import type { AdminRole } from '@setubandh/shared';
import { DATABASE } from '../../core/database';

/** Platform admins and their sessions (platform scope; only this module reads them). */
@Injectable()
export class AdminAuthRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  findByEmail(email: string) {
    return this.db.platform.query.platformAdmins.findFirst({
      where: eq(platformAdmins.email, email),
    });
  }

  /** Accept a TOTP step only if it is newer than the last one (atomic: no replay). */
  async acceptStep(adminId: string, step: number): Promise<boolean> {
    const rows = await this.db.platform
      .update(platformAdmins)
      .set({ totpLastStep: step })
      .where(
        and(
          eq(platformAdmins.id, adminId),
          or(isNull(platformAdmins.totpLastStep), lt(platformAdmins.totpLastStep, step)),
        ),
      )
      .returning({ id: platformAdmins.id });
    return rows.length === 1;
  }

  async createSession(input: {
    adminId: string;
    tokenHash: string;
    expiresAt: Date;
    ip: string;
    userAgent: string | undefined;
    now: Date;
  }): Promise<string> {
    const { now, ...values } = input;
    const [row] = await this.db.platform
      .insert(platformAdminSessions)
      .values({ ...values, userAgent: values.userAgent?.slice(0, 500) ?? null })
      .returning({ id: platformAdminSessions.id });
    await this.db.platform
      .update(platformAdmins)
      .set({ lastLoginAt: now })
      .where(eq(platformAdmins.id, input.adminId));
    return row!.id;
  }

  /** Swap the refresh token of a live session; null when it is unknown, revoked or expired. */
  async rotate(oldHash: string, newHash: string, now: Date) {
    const [row] = await this.db.platform
      .update(platformAdminSessions)
      .set({ tokenHash: newHash })
      .where(
        and(
          eq(platformAdminSessions.tokenHash, oldHash),
          isNull(platformAdminSessions.revokedAt),
          gt(platformAdminSessions.expiresAt, now),
        ),
      )
      .returning({
        id: platformAdminSessions.id,
        adminId: platformAdminSessions.adminId,
        expiresAt: platformAdminSessions.expiresAt,
      });
    return row ?? null;
  }

  async revoke(tokenHash: string, now: Date): Promise<void> {
    await this.db.platform
      .update(platformAdminSessions)
      .set({ revokedAt: now })
      .where(eq(platformAdminSessions.tokenHash, tokenHash));
  }

  /** The admin behind a live session, or null (signed out, expired, disabled). */
  async liveSessionAdmin(
    sessionId: string,
    adminId: string,
    now: Date,
  ): Promise<{ id: string; email: string; name: string; role: AdminRole } | null> {
    const [row] = await this.db.platform
      .select({
        id: platformAdmins.id,
        email: platformAdmins.email,
        name: platformAdmins.name,
        role: platformAdmins.role,
      })
      .from(platformAdminSessions)
      .innerJoin(platformAdmins, eq(platformAdmins.id, platformAdminSessions.adminId))
      .where(
        and(
          eq(platformAdminSessions.id, sessionId),
          eq(platformAdminSessions.adminId, adminId),
          isNull(platformAdminSessions.revokedAt),
          gt(platformAdminSessions.expiresAt, now),
          eq(platformAdmins.status, 'active'),
        ),
      );
    return row ?? null;
  }

  findById(adminId: string) {
    return this.db.platform.query.platformAdmins.findFirst({
      where: eq(platformAdmins.id, adminId),
    });
  }
}
