import { Secret, TOTP } from 'otpauth';

// TOTP for platform admins (M1-30): RFC 6238, 6 digits, 30 s, ±1 step, as for users (FR-AUTH-05).
export const ADMIN_TOTP_PERIOD = 30;

export function adminTotp(secretBase32: string, email: string): TOTP {
  return new TOTP({
    issuer: 'Setubandh AI Admin',
    label: email,
    algorithm: 'SHA1',
    digits: 6,
    period: ADMIN_TOTP_PERIOD,
    secret: Secret.fromBase32(secretBase32),
  });
}

/** The time step a code belongs to, or null when it is not valid now (±1 step). */
export function adminTotpStep(secretBase32: string, email: string, code: string, nowMs: number) {
  const delta = adminTotp(secretBase32, email).validate({
    token: code,
    timestamp: nowMs,
    window: 1,
  });
  return delta === null ? null : Math.floor(nowMs / 1000 / ADMIN_TOTP_PERIOD) + delta;
}

export const newAdminTotpSecret = (): string => new Secret({ size: 20 }).base32;
