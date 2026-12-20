import { createHash, randomInt } from 'node:crypto';
import { INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH, normaliseInviteCode } from '@setubandh/shared';

/** Only the SHA-256 of an invite code is stored (M1-31). Case and dashes do not matter. */
export const hashInviteCode = (code: string) =>
  createHash('sha256').update(normaliseInviteCode(code)).digest('hex');

/** A new code from the unambiguous alphabet, shown as XXXX-XXXX-XXXX. */
export function generateInviteCode(): string {
  let raw = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    raw += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)];
  }
  return raw.match(/.{4}/g)!.join('-');
}
