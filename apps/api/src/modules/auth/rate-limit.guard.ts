import {
  Inject,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '@setubandh/shared';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { CLOCK, type Clock } from '../../core/clock';
import { VALKEY } from '../../core/valkey';

export const AUTH_REQUESTS_PER_MINUTE = 30;
/**
 * Refreshing a session is counted apart, and higher: every page load does it, and a whole shop
 * shares one address. A refresh token is 32 random bytes, so there is nothing to guess.
 */
export const SESSION_REFRESHES_PER_MINUTE = 300;

const IS_SESSION_REFRESH = 'auth:sessionRefresh';
export const SessionRefresh = () => SetMetadata(IS_SESSION_REFRESH, true);

/** Per-IP limit on /v1/auth/* (requirements §14.3): fixed one-minute windows in Valkey. */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const nowMs = this.clock.now().getTime();
    const window = Math.floor(nowMs / 60_000);
    const isRefresh = this.reflector.get<boolean>(IS_SESSION_REFRESH, context.getHandler());
    const key = `t:auth:rl:${isRefresh ? 'refresh:' : ''}${request.ip}:${window}`;
    const limit = isRefresh ? SESSION_REFRESHES_PER_MINUTE : AUTH_REQUESTS_PER_MINUTE;
    const [[, count]] = (await this.valkey.multi().incr(key).expire(key, 120).exec()) as [
      [null, number],
    ];
    if (count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil(((window + 1) * 60_000 - nowMs) / 1000));
      throw new AppError('RATE_LIMITED', { details: { retryAfterSeconds } });
    }
    return true;
  }
}
