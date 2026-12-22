import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  type LoginRequest,
  type MfaChallengeResponse,
  type SessionResponse,
  type SignupConfigResponse,
  type SignupRequest,
  type TwoFactorLoginRequest,
} from '@setubandh/shared';
import type { Redis } from 'ioredis';
import { CLOCK, type Clock } from '../../core/clock';
import { ENV, type AppEnv } from '../../core/env';
import { MailerService } from '../../core/mailer';
import { existingAccount, resetPassword, verifyEmail } from '../email';
import { VALKEY } from '../../core/valkey';
import { AuthRepository, type RequestMeta } from './auth.repository';
import { BREACHED_PASSWORDS, type BreachedPasswordChecker } from './breached-passwords';
import { hashInviteCode } from './invite-codes';
import { LoginLockout } from './lockout';
import { hashPassword, verifyPassword } from './passwords';
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_MS, TokenService } from './tokens';
import { TwoFactorService } from './two-factor.service';
import { workspaceDefaults, workspaceSlug } from './workspace-defaults';

export const VERIFY_LINK_TTL_MS = 24 * 60 * 60 * 1000;
export const RESET_LINK_TTL_MS = 60 * 60 * 1000;
/** A token rotated this recently may be presented again by a parallel tab: retry, not an attack. */
export const REFRESH_REUSE_GRACE_MS = 10_000;

export interface IssuedSession {
  session: SessionResponse;
  refreshToken: string;
}

/** Password was right but the account has two-step sign-in: no session yet. */
export interface PendingMfa {
  challenge: MfaChallengeResponse;
}

export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;

interface StoredChallenge {
  userId: string;
  email: string;
  expiresAt: number;
}

/** Sign up, sign in, sessions and email verification (FR-AUTH-01..03, 11). */
@Injectable()
export class AuthService {
  constructor(
    private readonly repo: AuthRepository,
    private readonly tokens: TokenService,
    private readonly lockout: LoginLockout,
    private readonly mailer: MailerService,
    @Inject(BREACHED_PASSWORDS) private readonly breached: BreachedPasswordChecker,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ENV) private readonly env: AppEnv,
    @Inject(VALKEY) private readonly valkey: Redis,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /** Always resolves the same way whether or not the email exists (no account enumeration). */
  async signup(input: SignupRequest, meta: RequestMeta): Promise<void> {
    // Checked before anything else, so a refusal never tells whether the email has an account.
    const inviteCodeHash = await this.requiredInviteCode(input.inviteCode);
    await this.assertPasswordAllowed(input.password);
    const existing = await this.repo.findUserByEmail(input.email);
    if (existing) {
      await this.mailer.send(
        input.email,
        existingAccount({
          loginUrl: `${this.env.APP_URL}/login`,
          forgotUrl: `${this.env.APP_URL}/forgot`,
        }),
      );
      return;
    }
    const defaults = workspaceDefaults(input.timezone);
    const created = await this.repo.createAccount({
      inviteCodeHash,
      now: this.clock.now(),
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      workspace: {
        name: input.workspaceName,
        slug: workspaceSlug(input.workspaceName, randomBytes(4).toString('hex')),
        ...defaults,
      },
    });
    // The last use of the code went to a parallel signup.
    if (!created) throw new AppError('INVITE_CODE_REQUIRED');
    const { user } = created;
    await this.repo.recordSecurityEvent('signup', user.id, meta);
    await this.sendVerification(user.id, user.email, user.name);
  }

  signupConfig(): Promise<SignupConfigResponse> {
    return this.repo.signupMode().then((mode) => ({ mode }));
  }

  /** In `invite_code` mode: the hash of a usable code, or a refusal. In `open` mode: none. */
  private async requiredInviteCode(code: string | undefined): Promise<string | undefined> {
    if ((await this.repo.signupMode()) === 'open') return undefined;
    if (!code) throw new AppError('INVITE_CODE_REQUIRED');
    const hash = hashInviteCode(code);
    if (!(await this.repo.inviteCodeUsable(hash, this.clock.now()))) {
      throw new AppError('INVITE_CODE_REQUIRED', {
        message:
          'That invite code is not valid. Check it, or ask the person who gave it to you for a new one.',
      });
    }
    return hash;
  }

  async login(input: LoginRequest, meta: RequestMeta): Promise<IssuedSession | PendingMfa> {
    const lock = await this.lockout.check(input.email, meta.ip);
    if (lock.locked) {
      throw new AppError('TOO_MANY_ATTEMPTS', {
        details: { retryAfterSeconds: lock.retryAfterSeconds },
      });
    }
    const user = await this.repo.findUserByEmail(input.email);
    const ok = await verifyPassword(user?.passwordHash ?? null, input.password);
    if (!user || !ok) {
      const reachedLimit = await this.lockout.recordFailure(input.email, meta.ip);
      if (user) {
        await this.repo.recordSecurityEvent(
          reachedLimit ? 'login_locked' : 'login_failed',
          user.id,
          meta,
        );
      }
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (user.totpEnabled) return { challenge: await this.createChallenge(user.id, user.email) };
    return this.completeLogin(user, input.email, meta);
  }

  /** Second step (FR-AUTH-05). A challenge is single use: any answer, right or wrong, consumes it. */
  async loginWithSecondFactor(
    input: TwoFactorLoginRequest,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const key = `t:auth:mfa:${createHash('sha256').update(input.challengeToken).digest('hex')}`;
    const raw = await this.valkey.getdel(key);
    const stored = raw ? (JSON.parse(raw) as StoredChallenge) : null;
    if (!stored || stored.expiresAt <= this.clock.now().getTime())
      throw new AppError('SESSION_REVOKED');
    const lock = await this.lockout.check(stored.email, meta.ip);
    if (lock.locked) {
      throw new AppError('TOO_MANY_ATTEMPTS', {
        details: { retryAfterSeconds: lock.retryAfterSeconds },
      });
    }
    const user = await this.repo.findUserById(stored.userId);
    if (!user?.totpEnabled) throw new AppError('SESSION_REVOKED');
    const proof = 'code' in input ? { code: input.code } : { recoveryCode: input.recoveryCode };
    if (!(await this.twoFactor.verifyLogin(user, proof, meta))) {
      const reachedLimit = await this.lockout.recordFailure(stored.email, meta.ip);
      await this.repo.recordSecurityEvent(
        reachedLimit ? 'login_locked' : 'login_failed',
        user.id,
        meta,
        { step: 'second_factor' },
      );
      throw new AppError('INVALID_CREDENTIALS');
    }
    return this.completeLogin(user, stored.email, meta);
  }

  private async createChallenge(userId: string, email: string): Promise<MfaChallengeResponse> {
    const challengeToken = this.tokens.opaqueToken();
    const stored: StoredChallenge = {
      userId,
      email,
      expiresAt: this.clock.now().getTime() + MFA_CHALLENGE_TTL_MS,
    };
    const key = `t:auth:mfa:${createHash('sha256').update(challengeToken).digest('hex')}`;
    await this.valkey.set(key, JSON.stringify(stored), 'PX', MFA_CHALLENGE_TTL_MS);
    return { mfaRequired: true, challengeToken };
  }

  private async completeLogin(
    user: { id: string; email: string; name: string; emailVerifiedAt: Date | null },
    email: string,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    await this.lockout.clearAccount(email);
    await this.repo.recordLogin(user.id, this.clock.now());
    await this.repo.recordSecurityEvent('login_succeeded', user.id, meta);
    return this.issue(user, randomUUID(), meta);
  }

  /**
   * Start a session for an account that was just created from an invitation (FR-AUTH-06).
   * The invite link proved the email, so this behaves exactly like a successful login.
   */
  async startSession(
    user: { id: string; email: string; name: string; emailVerifiedAt: Date | null },
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    await this.repo.recordLogin(user.id, this.clock.now());
    await this.repo.recordSecurityEvent('login_succeeded', user.id, meta);
    return this.issue(user, randomUUID(), meta);
  }

  /** Rotate the refresh token. A token used twice revokes its whole family (FR-AUTH-03). */
  async refresh(refreshToken: string | undefined, meta: RequestMeta): Promise<IssuedSession> {
    if (!refreshToken) throw new AppError('SESSION_REVOKED');
    const now = this.clock.now();
    const row = await this.repo.findRefreshToken(this.tokens.hashRefreshToken(refreshToken));
    if (!row || row.revokedAt || row.expiresAt <= now) throw new AppError('SESSION_REVOKED');
    if (row.replacedAt) {
      if (now.getTime() - row.replacedAt.getTime() <= REFRESH_REUSE_GRACE_MS) {
        // Two tabs refreshed at once; the browser already holds the newer cookie. Ask to retry.
        throw new AppError('CONFLICT', {
          message: 'Session was just refreshed. Retry the request.',
        });
      }
      await this.repo.revokeFamily(row.userId, row.familyId, now);
      await this.repo.recordSecurityEvent('refresh_token_reuse', row.userId, meta, {
        familyId: row.familyId,
      });
      throw new AppError('SESSION_REVOKED');
    }
    if (!(await this.repo.markReplaced(row.id, now))) throw new AppError('CONFLICT');
    const user = await this.repo.findUserById(row.userId);
    if (!user) throw new AppError('SESSION_REVOKED');
    return this.issue(user, row.familyId, meta);
  }

  async logout(refreshToken: string | undefined, meta: RequestMeta): Promise<void> {
    if (!refreshToken) return;
    const row = await this.repo.findRefreshToken(this.tokens.hashRefreshToken(refreshToken));
    if (!row) return;
    await this.repo.revokeFamily(row.userId, row.familyId, this.clock.now());
    await this.repo.recordSecurityEvent('logout', row.userId, meta);
  }

  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    const now = this.clock.now();
    const userId = await this.repo.consumeEmailToken(
      this.tokens.hashEmailToken(token),
      'verify_email',
      now,
    );
    if (!userId) throw new AppError('TOKEN_INVALID');
    await this.repo.markEmailVerified(userId, now);
    await this.repo.recordSecurityEvent('email_verified', userId, meta);
  }

  /** Always "accepted": never reveals whether the email has an unverified account. */
  async resendVerification(email: string): Promise<void> {
    const user = await this.repo.findUserByEmail(email);
    if (user && !user.emailVerifiedAt) await this.sendVerification(user.id, user.email, user.name);
  }

  /** Always "accepted": never reveals whether an account exists (FR-AUTH-04). */
  async forgotPassword(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.repo.findUserByEmail(email);
    if (!user) return;
    const token = this.tokens.opaqueToken();
    await this.repo.insertEmailToken({
      userId: user.id,
      purpose: 'reset_password',
      tokenHash: this.tokens.hashEmailToken(token),
      expiresAt: new Date(this.clock.now().getTime() + RESET_LINK_TTL_MS),
    });
    await this.repo.recordSecurityEvent('password_reset_requested', user.id, meta);
    const link = `${this.env.APP_URL}/reset?token=${token}`;
    await this.mailer.send(user.email, resetPassword({ link }));
  }

  /** Single-use link; sets the new password and signs the user out everywhere (FR-AUTH-04). */
  async resetPassword(token: string, password: string, meta: RequestMeta): Promise<void> {
    await this.assertPasswordAllowed(password);
    const now = this.clock.now();
    const userId = await this.repo.consumeEmailToken(
      this.tokens.hashEmailToken(token),
      'reset_password',
      now,
    );
    if (!userId) throw new AppError('TOKEN_INVALID');
    await this.repo.updatePassword(userId, await hashPassword(password));
    await this.repo.revokeAllForUser(userId, now);
    await this.repo.recordSecurityEvent('password_reset', userId, meta);
  }

  async assertPasswordAllowed(password: string): Promise<void> {
    if (await this.breached.isBreached(password)) {
      throw new AppError('PASSWORD_REJECTED', {
        message: 'This password has appeared in a data breach. Choose a different one.',
        details: { fields: { password: 'This password has appeared in a data breach.' } },
      });
    }
  }

  private async sendVerification(userId: string, email: string, name: string): Promise<void> {
    const token = this.tokens.opaqueToken();
    await this.repo.insertEmailToken({
      userId,
      purpose: 'verify_email',
      tokenHash: this.tokens.hashEmailToken(token),
      expiresAt: new Date(this.clock.now().getTime() + VERIFY_LINK_TTL_MS),
    });
    const link = `${this.env.APP_URL}/verify?token=${token}`;
    await this.mailer.send(email, verifyEmail({ name, link }));
  }

  private async issue(
    user: { id: string; email: string; name: string; emailVerifiedAt: Date | null },
    familyId: string,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const now = this.clock.now();
    const refreshToken = this.tokens.opaqueToken();
    await this.repo.insertRefreshToken({
      userId: user.id,
      familyId,
      tokenHash: this.tokens.hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      userAgent: meta.userAgent?.slice(0, 500),
      ip: meta.ip,
    });
    const emailVerified = user.emailVerifiedAt !== null;
    const accessToken = await this.tokens.signAccess({
      sub: user.id,
      sid: familyId,
      ev: emailVerified,
    });
    return {
      refreshToken,
      session: {
        accessToken,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: { id: user.id, email: user.email, name: user.name, emailVerified },
      },
    };
  }
}
