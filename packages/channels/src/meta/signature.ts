import { createHmac, timingSafeEqual } from 'node:crypto';

const HEADER = /^sha256=([0-9a-f]{64})$/i;

/**
 * Meta's `X-Hub-Signature-256` check (requirements §10.4): HMAC-SHA256 of the exact bytes
 * received, keyed with the app secret, compared in constant time. A missing or malformed header
 * is simply invalid.
 */
export function isValidMetaSignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  const match = HEADER.exec(header?.trim() ?? '');
  if (!match?.[1]) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(match[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The header value Meta would send for `rawBody` (tests and local tools). */
export function metaSignature(rawBody: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

/** Constant-time string comparison (the verify token of the subscription handshake). */
export function constantTimeEquals(a: string, b: string): boolean {
  // Hash both sides first: equal-length digests, so neither the content nor the length leaks.
  const left = createHmac('sha256', 'compare').update(a, 'utf8').digest();
  const right = createHmac('sha256', 'compare').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

export interface SignedRequest {
  /** The person's app-scoped ID. */
  userId: string;
  issuedAt: number | null;
}

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * Meta's `signed_request` (data deletion callback, requirements §5.5): `<signature>.<payload>`,
 * both base64url; the signature is HMAC-SHA256 of the payload text with the app secret. Returns
 * null for anything malformed, unsigned or signed with another secret.
 */
export function parseSignedRequest(value: unknown, appSecret: string): SignedRequest | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const [sig, payload, extra] = value.split('.');
  if (!sig || !payload || extra !== undefined) return null;
  if (!BASE64URL.test(sig) || !BASE64URL.test(payload)) return null;
  const given = Buffer.from(sig, 'base64url');
  const expected = createHmac('sha256', appSecret).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { algorithm, user_id: userId, issued_at: issuedAt } = data as Record<string, unknown>;
  if (typeof algorithm !== 'string' || algorithm.toUpperCase() !== 'HMAC-SHA256') return null;
  if (typeof userId !== 'string' || !/^[0-9A-Za-z_-]{1,64}$/.test(userId)) return null;
  return { userId, issuedAt: typeof issuedAt === 'number' ? issuedAt : null };
}

/** A `signed_request` as Meta would send it (tests and the local sandbox). */
export function signRequest(payload: Record<string, unknown>, appSecret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', appSecret).update(body).digest('base64url');
  return `${sig}.${body}`;
}
