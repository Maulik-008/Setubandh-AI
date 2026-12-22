import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ADMIN_PAGE_SIZE,
  AppError,
  type AdminCreateInviteCodeRequest,
  type AdminCreatedInviteCode,
  type AdminInviteCode,
  type AdminInviteCodeList,
  type AdminSetSignupModeRequest,
  type AdminSignupSettings,
  type InviteCodeState,
} from '@setubandh/shared';
import { CLOCK, type Clock } from '../../core/clock';
import { PlatformAuditService } from '../audit';
import { generateInviteCode, hashInviteCode } from '../auth';
import { decodeCursor, paged } from './admin-paging';
import { AdminSignupRepository, type InviteCodeRow } from './admin-signup.repository';
import type { CurrentAdminContext } from './admin.guard';

/** Signup mode and invite codes (M1-31, plan §4.6 "Signup"). Every write is audited with a reason. */
@Injectable()
export class AdminSignupService {
  private readonly logger = new Logger(AdminSignupService.name);

  constructor(
    private readonly repo: AdminSignupRepository,
    private readonly audit: PlatformAuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async settings(): Promise<AdminSignupSettings> {
    const { mode, updatedAt } = await this.repo.signupMode();
    return { mode, updatedAt: updatedAt?.toISOString() ?? null };
  }

  async setMode(
    admin: CurrentAdminContext,
    body: AdminSetSignupModeRequest,
  ): Promise<AdminSignupSettings> {
    const before = await this.repo.signupMode();
    await this.repo.setSignupMode(body.mode, admin.id);
    await this.audit.record({
      adminId: admin.id,
      action: 'settings.change',
      target: { type: 'setting', id: 'signup_mode' },
      before: { signupMode: before.mode },
      after: { signupMode: body.mode },
      reason: body.reason,
      ip: admin.ip,
    });
    this.logger.log({ adminId: admin.id, mode: body.mode }, 'Signup mode changed');
    return this.settings();
  }

  async invites(cursor: string | undefined): Promise<AdminInviteCodeList> {
    const { page, nextCursor } = paged(
      await this.repo.invitePage(ADMIN_PAGE_SIZE + 1, decodeCursor(cursor)),
    );
    const now = this.clock.now();
    return { items: page.map((r) => toInviteCode(r, now)), nextCursor };
  }

  async createInvite(
    admin: CurrentAdminContext,
    body: AdminCreateInviteCodeRequest,
  ): Promise<AdminCreatedInviteCode> {
    const now = this.clock.now();
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    if (expiresAt && expiresAt <= now) {
      throw new AppError('VALIDATION_FAILED', {
        details: { fields: { expiresAt: 'Choose a date in the future.' } },
      });
    }
    const code = generateInviteCode();
    const row = await this.repo.createInvite({
      codeHash: hashInviteCode(code),
      hint: code.slice(-4),
      label: body.label,
      maxUses: body.maxUses,
      expiresAt,
      createdBy: admin.id,
    });
    const inviteCode = toInviteCode({ ...row, cursorAt: '' }, now);
    // The plain code is returned once and never stored or logged.
    await this.audit.record({
      adminId: admin.id,
      action: 'invite_code.create',
      target: { type: 'invite_code', id: row.id },
      before: undefined,
      after: auditView(inviteCode),
      reason: body.reason,
      ip: admin.ip,
    });
    return { inviteCode, code };
  }

  async revokeInvite(
    admin: CurrentAdminContext,
    id: string,
    reason: string,
  ): Promise<AdminInviteCode> {
    const now = this.clock.now();
    const row = await this.repo.revokeInvite(id, now);
    if (!row) {
      if (!(await this.repo.inviteExists(id))) throw new AppError('NOT_FOUND');
      throw new AppError('CONFLICT', { message: 'This code is already revoked.' });
    }
    const inviteCode = toInviteCode({ ...row, cursorAt: '' }, now);
    await this.audit.record({
      adminId: admin.id,
      action: 'invite_code.revoke',
      target: { type: 'invite_code', id },
      before: { revokedAt: null },
      after: auditView(inviteCode),
      reason,
      ip: admin.ip,
    });
    return inviteCode;
  }
}

function stateOf(r: InviteCodeRow, now: Date): InviteCodeState {
  if (r.revokedAt) return 'revoked';
  if (r.usedCount >= r.maxUses) return 'used_up';
  if (r.expiresAt && r.expiresAt <= now) return 'expired';
  return 'active';
}

function toInviteCode(r: InviteCodeRow, now: Date): AdminInviteCode {
  return {
    id: r.id,
    hint: r.hint,
    label: r.label,
    maxUses: r.maxUses,
    usedCount: r.usedCount,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    state: stateOf(r, now),
    createdAt: r.createdAt.toISOString(),
  };
}

/** What the audit log keeps about a code: never the code itself. */
const auditView = (c: AdminInviteCode) => ({
  hint: c.hint,
  label: c.label,
  maxUses: c.maxUses,
  expiresAt: c.expiresAt,
  state: c.state,
});
