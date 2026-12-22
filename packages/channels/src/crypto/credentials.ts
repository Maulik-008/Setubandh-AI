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

/** What `credentials_enc` holds for Messenger and Instagram (M1-24): the Page token, sealed. */
export const pageCredentialsSchema = z.object({ pageAccessToken: z.string().min(1) });
export type PageCredentials = z.infer<typeof pageCredentialsSchema>;

export function sealPageCredentials(box: SecretBox, credentials: PageCredentials): string {
  return box.seal(JSON.stringify(pageCredentialsSchema.parse(credentials)));
}

export function openPageCredentials(box: SecretBox, sealed: string): PageCredentials {
  return pageCredentialsSchema.parse(JSON.parse(box.open(sealed)) as unknown);
}
