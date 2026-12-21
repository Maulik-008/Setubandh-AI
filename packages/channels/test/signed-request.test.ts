import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseSignedRequest, signRequest } from '../src';

// M1-32: Meta's data deletion callback sends a signed_request.
const SECRET = 'app-secret-for-tests';
const payload = { algorithm: 'HMAC-SHA256', issued_at: 1_766_300_000, user_id: '1234567890' };

describe('parseSignedRequest (M1-32)', () => {
  it('accepts a request signed with the app secret and returns the app-scoped id', () => {
    expect(parseSignedRequest(signRequest(payload, SECRET), SECRET)).toEqual({
      userId: '1234567890',
      issuedAt: 1_766_300_000,
    });
  });

  it('refuses another secret, a changed payload and a wrong algorithm', () => {
    expect(parseSignedRequest(signRequest(payload, 'other'), SECRET)).toBeNull();
    const [sig] = signRequest(payload, SECRET).split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, user_id: '999' })).toString(
      'base64url',
    );
    expect(parseSignedRequest(`${sig}.${forged}`, SECRET)).toBeNull();
    expect(
      parseSignedRequest(signRequest({ ...payload, algorithm: 'none' }, SECRET), SECRET),
    ).toBeNull();
  });

  it('refuses malformed input without throwing', () => {
    for (const value of [
      undefined,
      42,
      '',
      'onlyonepart',
      'a.b.c',
      'not base64!.x',
      signRequest({ algorithm: 'HMAC-SHA256' }, SECRET),
      signRequest({ ...payload, user_id: 'has spaces' }, SECRET),
      `${'a'.repeat(5000)}.b`,
    ]) {
      expect(parseSignedRequest(value, SECRET)).toBeNull();
    }
    // A signed payload that is not JSON.
    const text = Buffer.from('not json').toString('base64url');
    const sig = createHmac('sha256', SECRET).update(text).digest('base64url');
    expect(parseSignedRequest(`${sig}.${text}`, SECRET)).toBeNull();
  });
});
