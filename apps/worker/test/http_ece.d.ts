// http_ece 1.x has no bundled types; the tests use only decrypt (RFC 8188 / RFC 8291 receiver).
declare module 'http_ece' {
  import type { ECDH } from 'node:crypto';
  export function decrypt(
    buffer: Buffer,
    params: { version: 'aes128gcm'; privateKey: ECDH; authSecret: Buffer | string },
  ): Buffer;
}
