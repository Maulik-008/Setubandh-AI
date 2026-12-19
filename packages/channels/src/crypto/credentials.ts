import { z } from '@setubandh/shared';
import type { SecretBox } from './secret-box';

/** What `channels.credentials_enc` holds for WhatsApp (M1-16), sealed. Never logged or returned. */
export const whatsappCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  pin: z.string().regex(/^\d{6}$/),
});
export type WhatsappCredentials = z.infer<typeof whatsappCredentialsSchema>;

export function sealWhatsappCredentials(box: SecretBox, credentials: WhatsappCredentials): string {
  return box.seal(JSON.stringify(whatsappCredentialsSchema.parse(credentials)));
}

/** Open and validate; throws on a wrong key, tampering or an unexpected shape. */
export function openWhatsappCredentials(box: SecretBox, sealed: string): WhatsappCredentials {
  return whatsappCredentialsSchema.parse(JSON.parse(box.open(sealed)) as unknown);
}
