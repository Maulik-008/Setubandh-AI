// Public entry of the auth module.
export { AuthModule } from './auth.module';
export { AuthService, type IssuedSession } from './auth.service';
export { TokenService } from './tokens';
export { hashPassword } from './passwords';
export { withSessionCookie } from './session-cookie';
export { AuthRateLimitGuard, SessionRefresh } from './rate-limit.guard';
export { LoginLockout } from './lockout';
export { verifyPassword } from './passwords';
export type { RequestMeta } from './auth.repository';
export { CurrentUser, RequireVerifiedEmail, type AuthUser } from './auth.guard';
export { Public } from '../../core/access';
export {
  BREACHED_PASSWORDS,
  HibpBreachedPasswords,
  type BreachedPasswordChecker,
} from './breached-passwords';
export { workspaceDefaults, workspaceSlug } from './workspace-defaults';
export { generateInviteCode, hashInviteCode } from './invite-codes';
