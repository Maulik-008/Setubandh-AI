import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '@setubandh/shared';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { ADMIN_PERMISSIONS_KEY, IS_PUBLIC } from '../../core/access';
import { CLOCK, type Clock } from '../../core/clock';
import { ENV, type AppEnv } from '../../core/env';
import { VALKEY } from '../../core/valkey';
import type { AuthUser } from '../auth';

type LimitedRequest = FastifyRequest & { user?: AuthUser; tenantId?: string };

const WINDOW_MS = 60_000;

/**
 * Global guard, after TenantGuard: per-user and per-workspace request limits (M1-33; requirements
 * §5.4). Fixed one-minute windows in Valkey, like the auth limiter. Public routes keep their own
 * per-IP limit and are not counted; Admin lite is behind its own login and TOTP.
 */
@Injectable()
export class ApiRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    if (this.reflector.getAllAndOverride<unknown>(ADMIN_PERMISSIONS_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest<LimitedRequest>();
    if (!request.user) return true; // AuthGuard has already refused; nothing to count
    const nowMs = this.clock.now().getTime();
    const window = Math.floor(nowMs / WINDOW_MS);
    const userKey = `t:api:rl:u:${request.user.id}:${window}`;
    const tenantKey = request.tenantId ? `t:api:rl:t:${request.tenantId}:${window}` : null;

    const multi = this.valkey.multi().incr(userKey).expire(userKey, 120);
    if (tenantKey) multi.incr(tenantKey).expire(tenantKey, 120);
    const results = (await multi.exec()) as [Error | null, number][];
    const userCount = results[0]![1];
    const tenantCount = tenantKey ? results[2]![1] : 0;

    if (
      userCount > this.env.API_USER_REQUESTS_PER_MINUTE ||
      tenantCount > this.env.API_TENANT_REQUESTS_PER_MINUTE
    ) {
      const retryAfterSeconds = Math.max(1, Math.ceil(((window + 1) * WINDOW_MS - nowMs) / 1000));
      throw new AppError('RATE_LIMITED', { details: { retryAfterSeconds } });
    }
    return true;
  }
}
