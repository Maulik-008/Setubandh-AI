import { hkdfSync } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { CLOCK, type Clock } from '../../core/clock';
import { ENV, type AppEnv } from '../../core/env';

export const ADMIN_ACCESS_TTL_SECONDS = 15 * 60;
const ISSUER = 'setubandh';
export const ADMIN_AUDIENCE = 'setubandh-admin';

export interface AdminClaims {
  /** platform admin id */
  sub: string;
  /** admin session id */
  sid: string;
}

/**
 * Admin access tokens (M1-30, FR-ADM-17): JWT HS256, 15 minutes, their own audience and their own
 * key, derived from JWT_ACCESS_SECRET with HKDF. A tenant token can never pass here, and an admin
 * token can never pass the tenant guard (different key and audience).
 */
@Injectable()
export class AdminTokenService {
  private readonly key: Uint8Array;

  constructor(
    @Inject(ENV) env: AppEnv,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.key = new Uint8Array(
      hkdfSync('sha256', env.JWT_ACCESS_SECRET, '', 'setubandh-admin-access', 32),
    );
  }

  sign(claims: AdminClaims): Promise<string> {
    const now = Math.floor(this.clock.now().getTime() / 1000);
    return new SignJWT({ sid: claims.sid })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setAudience(ADMIN_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + ADMIN_ACCESS_TTL_SECONDS)
      .sign(this.key);
  }

  /** The claims, or null for any invalid, expired, foreign or forged token. */
  async verify(token: string): Promise<AdminClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: ADMIN_AUDIENCE,
        currentDate: this.clock.now(),
      });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      return { sub: payload.sub, sid: payload.sid };
    } catch {
      return null;
    }
  }
}
