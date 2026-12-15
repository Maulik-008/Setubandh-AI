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
