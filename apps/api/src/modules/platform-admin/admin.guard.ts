import {
  createParamDecorator,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ADMIN_ROLE_PERMISSIONS,
  AppError,
  type AdminPermission,
  type AdminRole,
} from '@setubandh/shared';
import type { FastifyRequest } from 'fastify';
import { ADMIN_PERMISSIONS_KEY, IS_PUBLIC } from '../../core/access';
import { CLOCK, type Clock } from '../../core/clock';
import { AdminAuthRepository } from './admin-auth.repository';
import { AdminTokenService } from './admin-tokens';

export interface CurrentAdminContext {
  id: string;
  sessionId: string;
  email: string;
  name: string;
  role: AdminRole;
  ip: string;
}

type AdminRequest = FastifyRequest & { admin?: CurrentAdminContext };

/** The signed-in platform admin, set by AdminGuard. */
export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): CurrentAdminContext =>
    ctx.switchToHttp().getRequest<AdminRequest>().admin!,
);

/**
 * Global guard for the admin realm (M1-30). It acts only on routes marked `@AdminPermission`:
 * the admin token must verify, its session must be live, the admin active, and their role must
 * hold every listed permission (requirements §6.3). The session is read on every request, so a
 * sign-out or a disabled admin takes effect at once.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AdminTokenService,
    private readonly repo: AdminAuthRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndOverride<AdminPermission[] | undefined>(
      ADMIN_PERMISSIONS_KEY,
      targets,
    );
    if (!required) return true; // not an admin route: the tenant guards decide
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const claims = token ? await this.tokens.verify(token) : null;
    if (!claims) throw new AppError('UNAUTHENTICATED');
    const admin = await this.repo.liveSessionAdmin(claims.sid, claims.sub, this.clock.now());
    if (!admin) throw new AppError('UNAUTHENTICATED');
    const missing = required.find((p) => !ADMIN_ROLE_PERMISSIONS[admin.role].includes(p));
    if (missing) throw new AppError('FORBIDDEN', { details: { permission: missing } });
    request.admin = { ...admin, sessionId: claims.sid, ip: request.ip };
    return true;
  }
}
