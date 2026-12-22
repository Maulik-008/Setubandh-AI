import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  inviteCodes,
  isNull,
  sql,
  systemSettings,
  type Database,
} from '@setubandh/db';
import { SIGNUP_MODES, type SignupMode } from '@setubandh/shared';
import { DATABASE } from '../../core/database';
import { before, type Position } from './admin-paging';

export type InviteCodeRow = typeof inviteCodes.$inferSelect & { cursorAt: string };

/** Signup mode and invite codes (M1-31): platform tables, read and written by admins only. */
@Injectable()
export class AdminSignupRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async signupMode(): Promise<{ mode: SignupMode; updatedAt: Date | null }> {
    const [row] = await this.db.platform
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, 'signup_mode'))
      .limit(1);
    return {
      mode: SIGNUP_MODES.find((m) => m === row?.value) ?? 'invite_code',
      updatedAt: row?.updatedBy ? row.updatedAt : null,
    };
  }

  async setSignupMode(mode: SignupMode, adminId: string): Promise<void> {
    const row = { value: mode, updatedBy: adminId, updatedAt: new Date() };
    await this.db.platform
      .insert(systemSettings)
      .values({ key: 'signup_mode', ...row })
      .onConflictDoUpdate({ target: systemSettings.key, set: row });
  }

  invitePage(limit: number, after?: Position): Promise<InviteCodeRow[]> {
    return this.db.platform
      .select({
        id: inviteCodes.id,
        codeHash: inviteCodes.codeHash,
        hint: inviteCodes.hint,
        label: inviteCodes.label,
        maxUses: inviteCodes.maxUses,
        usedCount: inviteCodes.usedCount,
        expiresAt: inviteCodes.expiresAt,
        revokedAt: inviteCodes.revokedAt,
        createdBy: inviteCodes.createdBy,
        createdAt: inviteCodes.createdAt,
        updatedAt: inviteCodes.updatedAt,
        cursorAt: sql<string>`${inviteCodes.createdAt}::text`,
      })
      .from(inviteCodes)
      .where(before(sql`${inviteCodes.createdAt}`, sql`${inviteCodes.id}`, after))
      .orderBy(desc(inviteCodes.createdAt), desc(inviteCodes.id))
      .limit(limit);
  }

  async createInvite(row: {
    codeHash: string;
    hint: string;
    label: string;
    maxUses: number;
    expiresAt: Date | null;
    createdBy: string;
  }) {
    const [created] = await this.db.platform.insert(inviteCodes).values(row).returning();
    return created!;
  }

  /** Revoke once; null when the code does not exist or was already revoked. */
  async revokeInvite(id: string, at: Date) {
    const [row] = await this.db.platform
      .update(inviteCodes)
      .set({ revokedAt: at, updatedAt: at })
      .where(and(eq(inviteCodes.id, id), isNull(inviteCodes.revokedAt)))
      .returning();
    return row ?? null;
  }

  async inviteExists(id: string): Promise<boolean> {
    const [row] = await this.db.platform
      .select({ id: inviteCodes.id })
      .from(inviteCodes)
      .where(eq(inviteCodes.id, id))
      .limit(1);
    return row !== undefined;
  }
}
