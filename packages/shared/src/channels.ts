import { z } from './zod';

// Channels (M1-16; requirements §10.2, §11, FR-CH-01). Facebook and Instagram join in M1-24.

export const CHANNEL_TYPES = ['whatsapp', 'messenger', 'instagram'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Channel health (plan §4.2): `needs_attention` after an auth failure, `disconnected` by choice. */
export const CHANNEL_STATUSES = ['connected', 'needs_attention', 'disconnected'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** Beta limits per workspace (plan §4.2). Editable per tenant from Admin lite later (M1-31). */
export const BETA_CHANNEL_LIMITS: Readonly<Record<ChannelType, number>> = {
  whatsapp: 1,
  messenger: 2,
  instagram: 2,
};

/** WhatsApp phone number quality (Meta's `quality_rating`). */
export const WA_QUALITY_RATINGS = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'] as const;
export type WaQualityRating = (typeof WA_QUALITY_RATINGS)[number];

/** Message template review states as Meta reports them. */
export const WA_TEMPLATE_STATUSES = [
  'APPROVED',
  'PENDING',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'IN_APPEAL',
  'PENDING_DELETION',
  'DELETED',
  'LIMIT_EXCEEDED',
  'ARCHIVED',
  'UNKNOWN',
] as const;
export type WaTemplateStatus = (typeof WA_TEMPLATE_STATUSES)[number];

/** `GET /v1/channels/whatsapp/config`: what the browser needs to open Embedded Signup. */
export const whatsappConfigResponseSchema = z.object({
  appId: z.string(),
  configId: z.string(),
  graphVersion: z.string(),
  /** Facebook JS SDK to load: Meta's, or the local sandbox's fake (`pnpm sandbox`). */
  sdkUrl: z.url(),
});
export type WhatsappConfigResponse = z.infer<typeof whatsappConfigResponseSchema>;

const metaId = z
  .string()
  .trim()
  .regex(/^\d{1,32}$/, { error: 'Must be a Meta id (digits only).' });

/** `POST /v1/channels/whatsapp/embedded-signup`: what the popup returned. */
export const embeddedSignupRequestSchema = z
  .object({
    code: z.string().trim().min(1).max(2048),
    wabaId: metaId,
    phoneNumberId: metaId,
  })
  .strict();
export type EmbeddedSignupRequest = z.infer<typeof embeddedSignupRequestSchema>;

/**
 * A channel as the API returns it: an explicit allowlist. Credentials (token, PIN) and raw Meta
 * data are never part of a response (M1-16 spec).
 */
export const channelResponseSchema = z.object({
  id: z.uuid(),
  type: z.enum(CHANNEL_TYPES),
  name: z.string(),
  status: z.enum(CHANNEL_STATUSES),
  displayNumber: z.string().nullable(),
  verifiedName: z.string().nullable(),
  quality: z.enum(WA_QUALITY_RATINGS).nullable(),
  tier: z.string().nullable(),
  connectedAt: z.iso.datetime(),
});
export type ChannelResponse = z.infer<typeof channelResponseSchema>;

export const channelListResponseSchema = z.object({ channels: z.array(channelResponseSchema) });
export type ChannelListResponse = z.infer<typeof channelListResponseSchema>;
