// Legal pages and consent (M1-32, plan §4.7, P10-06).
import { z } from './zod';

/** The version of the Terms, Privacy Policy and Acceptable Use Policy. Bump it when the text changes. */
export const LEGAL_VERSION = '2026-12-21';

export const LEGAL_PAGES = [
  { slug: 'terms', title: 'Terms of Service', path: '/legal/terms' },
  { slug: 'privacy', title: 'Privacy Policy', path: '/legal/privacy' },
  { slug: 'acceptable-use', title: 'Acceptable Use Policy', path: '/legal/acceptable-use' },
] as const;
export type LegalPageSlug = (typeof LEGAL_PAGES)[number]['slug'];

export const ACCEPT_TERMS_MESSAGE =
  'Accept the Terms, Privacy Policy and Acceptable Use Policy to create an account.';

/** Who runs the service and how to reach them, from server config (M1-32). */
export const legalInfoResponseSchema = z
  .object({
    version: z.string(),
    entity: z.string(),
    email: z.string(),
    grievanceOfficer: z.string(),
  })
  .openapi('LegalInfo');
export type LegalInfoResponse = z.infer<typeof legalInfoResponseSchema>;
