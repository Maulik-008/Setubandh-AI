import { z } from './zod';

// Channels (M1-16; requirements §10.2, §11, FR-CH-01). Facebook and Instagram (M1-24; §10.3).

export const CHANNEL_TYPES = ['whatsapp', 'messenger', 'instagram'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Channel health (plan §4.2): `needs_attention` after an auth failure, `disconnected` by choice. */
export const CHANNEL_STATUSES = ['connected', 'needs_attention', 'disconnected'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/**
 * Why a channel needs attention (M1-26): Meta refused its token, a messaging permission was
 * removed, or Meta restricted the account. Null when `connected` or `disconnected`.
 */
export const CHANNEL_STATUS_REASONS = [
  'token_invalid',
  'permission_missing',
  'account_restricted',
] as const;
export type ChannelStatusReason = (typeof CHANNEL_STATUS_REASONS)[number];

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

/** `GET /v1/channels/facebook/config`: what the browser needs for Facebook Login for Business. */
export const facebookConfigResponseSchema = whatsappConfigResponseSchema;
export type FacebookConfigResponse = WhatsappConfigResponse;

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
  /** The Instagram handle (M1-24); null for other channels. */
  username: z.string().nullable(),
  connectedAt: z.iso.datetime(),
  // Health (M1-26; FR-CH-04).
  statusReason: z.enum(CHANNEL_STATUS_REASONS).nullable(),
  /** When the last inbound event for this channel was processed. */
  lastWebhookAt: z.iso.datetime().nullable(),
  /** When Meta says the token expires; null when it does not, or is not known yet. */
  tokenExpiresAt: z.iso.datetime().nullable(),
  /** When the daily check last ran for this channel. */
  checkedAt: z.iso.datetime().nullable(),
});
export type ChannelResponse = z.infer<typeof channelResponseSchema>;

export const channelListResponseSchema = z.object({ channels: z.array(channelResponseSchema) });
export type ChannelListResponse = z.infer<typeof channelListResponseSchema>;

/** `/v1/channels/:id/…` path parameters (M1-26). */
export const channelParamsSchema = z.object({ id: z.uuid() }).strict();
export type ChannelParams = z.infer<typeof channelParamsSchema>;

/** `GET /v1/channels/:id/health` (M1-26; FR-CH-04): the health fields of one channel. */
export const channelHealthResponseSchema = channelResponseSchema.pick({
  id: true,
  status: true,
  statusReason: true,
  lastWebhookAt: true,
  tokenExpiresAt: true,
  checkedAt: true,
  quality: true,
  tier: true,
});
export type ChannelHealthResponse = z.infer<typeof channelHealthResponseSchema>;

// Facebook Pages and Instagram (M1-24). The Page token stays on the server: the picker gets ids,
// names and states only.

/**
 * Whether an asset can be picked: free, already in this workspace, or in another workspace.
 * `reconnect` (M1-26): this workspace has it as a channel that needs attention or was
 * disconnected; picking it reconnects that channel and keeps its history.
 */
export const META_ASSET_STATES = [
  'available',
  'connected_here',
  'connected_elsewhere',
  'reconnect',
] as const;
export type MetaAssetState = (typeof META_ASSET_STATES)[number];

/** `POST /v1/channels/facebook/pages`: the code Facebook Login returned. */
export const facebookPagesRequestSchema = z
  .object({ code: z.string().trim().min(1).max(2048) })
  .strict();
export type FacebookPagesRequest = z.infer<typeof facebookPagesRequestSchema>;

export const facebookPageOptionSchema = z.object({
  pageId: z.string(),
  name: z.string(),
  state: z.enum(META_ASSET_STATES),
  /** The linked Instagram professional account; null when none (a personal account cannot link). */
  instagram: z
    .object({
      accountId: z.string(),
      username: z.string().nullable(),
      state: z.enum(META_ASSET_STATES),
    })
    .nullable(),
});
export type FacebookPageOption = z.infer<typeof facebookPageOptionSchema>;

export const facebookPagesResponseSchema = z.object({
  /** Names the server-side sign-in for the connect step; expires after 15 minutes. */
  sessionId: z.string(),
  pages: z.array(facebookPageOptionSchema),
});
export type FacebookPagesResponse = z.infer<typeof facebookPagesResponseSchema>;

/** `POST /v1/channels/facebook/connect`: the Pages and Instagram accounts picked. */
export const facebookConnectRequestSchema = z
  .object({
    sessionId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{16,64}$/, { error: 'This sign-in has expired. Connect again.' }),
    pageIds: z.array(metaId).max(10).default([]),
    instagramAccountIds: z.array(metaId).max(10).default([]),
  })
  .strict()
  .refine((v) => v.pageIds.length + v.instagramAccountIds.length > 0, {
    error: 'Choose at least one Page or Instagram account.',
    path: ['pageIds'],
  });
export type FacebookConnectRequest = z.infer<typeof facebookConnectRequestSchema>;

export const facebookConnectResponseSchema = z.object({ channels: z.array(channelResponseSchema) });
export type FacebookConnectResponse = z.infer<typeof facebookConnectResponseSchema>;
