import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ADMIN_ROLE_PERMISSIONS,
  ADMIN_SESSION_HOURS,
  AppError,
  type AdminLoginRequest,
  type AdminProfile,
  type AdminRole,
  type AdminSessionResponse,
} from '@setubandh/shared';
import { CLOCK, type Clock } from '../../core/clock';
import { createSecretBox, type SecretBox } from '../../core/crypto';
import { ENV, type AppEnv } from '../../core/env';
import { PlatformAuditService } from '../audit';
import { verifyPassword, type RequestMeta } from '../auth';
import { AdminAuthRepository } from './admin-auth.repository';
import { AdminLoginLockout } from './admin-lockout';
import { adminTotpStep } from './admin-totp';
import { AdminTokenService } from './admin-tokens';

export interface IssuedAdminSession {
  session: AdminSessionResponse;
  refreshToken: string;
  expiresAt: Date;
}

export const adminProfile = (admin: {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
}): AdminProfile => ({
  id: admin.id,
  email: admin.email,
  name: admin.name,
  role: admin.role,
  permissions: [...ADMIN_ROLE_PERMISSIONS[admin.role]],
});

/**
 * The admin realm's sign-in (M1-30, FR-ADM-17): email, password and a TOTP code in one step;
 * the code is never optional. Sessions last at most 12 hours and rotate their refresh token.
 */
@Injectable()
export class AdminAuthService {
  private readonly logger = new Logger(AdminAuthService.name);
  private readonly box: SecretBox;

  constructor(
    private readonly repo: AdminAuthRepository,
    private readonly tokens: AdminTokenService,
    private readonly lockout: AdminLoginLockout,
    private readonly audit: PlatformAuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ENV) private readonly env: AppEnv,
  ) {
    this.box = createSecretBox(env.ENCRYPTION_KEY);
  }

  private hash(token: string): string {
    return createHmac('sha256', this.env.JWT_REFRESH_SECRET).update(`admin:${token}`).digest('hex');
  }

  async login(input: AdminLoginRequest, meta: RequestMeta): Promise<IssuedAdminSession> {
    const lock = await this.lockout.check(input.email, meta.ip);
    if (lock.locked) {
      throw new AppError('TOO_MANY_ATTEMPTS', {
        details: { retryAfterSeconds: lock.retryAfterSeconds },
      });
    }
    const admin = await this.repo.findByEmail(input.email);
    const passwordOk = await verifyPassword(admin?.passwordHash ?? null, input.password);
    const now = this.clock.now();
    let step: number | null = null;
    if (admin && passwordOk && admin.status === 'active') {
      step = adminTotpStep(
        this.box.open(admin.totpSecretEnc),
        admin.email,
        input.code,
        now.getTime(),
      );
    }
    // Wrong email, password, code or a reused code all look the same to the caller.
    if (!admin || step === null || !(await this.repo.acceptStep(admin.id, step))) {
      await this.lockout.recordFailure(input.email, meta.ip);
      this.logger.warn({ event: 'admin.login_failed', ip: meta.ip }, 'admin sign-in refused');
      throw new AppError('ADMIN_LOGIN_FAILED');
    }
    await this.lockout.clearAccount(input.email);
    const refreshToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + ADMIN_SESSION_HOURS * 3_600_000);
    const sessionId = await this.repo.createSession({
      adminId: admin.id,
      tokenHash: this.hash(refreshToken),
      expiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
      now,
    });
    await this.audit.record({
      adminId: admin.id,
      action: 'admin.login',
      target: { type: 'platform_admin', id: admin.id },
      reason: 'Signed in',
      ip: meta.ip,
    });
    return {
      session: {
        accessToken: await this.tokens.sign({ sub: admin.id, sid: sessionId }),
        admin: adminProfile(admin),
      },
      refreshToken,
      expiresAt,
    };
  }

  /** A fresh access token and refresh token for a live session; the 12-hour cap stays. */
  async refresh(refreshToken: string | undefined): Promise<IssuedAdminSession> {
    if (!refreshToken) throw new AppError('UNAUTHENTICATED');
    const next = randomBytes(32).toString('base64url');
    const now = this.clock.now();
    const rotated = await this.repo.rotate(this.hash(refreshToken), this.hash(next), now);
    if (!rotated) throw new AppError('UNAUTHENTICATED');
    const admin = await this.repo.liveSessionAdmin(rotated.id, rotated.adminId, now);
    if (!admin) throw new AppError('UNAUTHENTICATED');
    return {
      session: {
        accessToken: await this.tokens.sign({ sub: admin.id, sid: rotated.id }),
        admin: adminProfile(admin),
      },
      refreshToken: next,
      expiresAt: rotated.expiresAt,
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.repo.revoke(this.hash(refreshToken), this.clock.now());
  }
}
