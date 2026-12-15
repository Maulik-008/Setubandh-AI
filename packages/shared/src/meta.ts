import { z } from './zod';

// Meta webhook contracts (M1-15; requirements §10.4). The ingress only needs the envelope and
// the asset ids that route an event to a workspace; the adapters (M1-17, M1-25) read the rest.

/** Which Meta asset a `channel_routes` row maps to a workspace. */
export const CHANNEL_ROUTE_TYPES = [
  'wa_phone_number',
  'wa_business_account',
  'fb_page',
  'ig_account',
] as const;
export type ChannelRouteType = (typeof CHANNEL_ROUTE_TYPES)[number];

/** Asset ids found in one delivery, by route type (only types that occur are present). */
export type MetaAssetIds = Partial<Record<ChannelRouteType, string[]>>;

/** `GET /webhooks/meta`: Meta's subscription check. */
export const metaVerifyQuerySchema = z.object({
  'hub.mode': z.string().max(64),
  'hub.verify_token': z.string().max(512),
  'hub.challenge': z.string().min(1).max(512),
});
export type MetaVerifyQuery = z.infer<typeof metaVerifyQuerySchema>;

const id = z.union([z.string(), z.number()]).transform(String);

/**
 * The parts of a delivery the ingress reads: `object`, `entry[].id` and, for WhatsApp,
 * `entry[].changes[].value.metadata.phone_number_id`. Everything else passes through untouched.
 */
export const metaWebhookEnvelopeSchema = z.looseObject({
  object: z.string().min(1).max(64),
  entry: z
    .array(
      z.looseObject({
        id: id.optional(),
        changes: z
          .array(
            z.looseObject({
              field: z.string().optional(),
              value: z
                .looseObject({
                  metadata: z.looseObject({ phone_number_id: id.optional() }).optional(),
                })
                .optional(),
            }),
          )
          .optional(),
      }),
    )
    .max(1000),
});
export type MetaWebhookEnvelope = z.infer<typeof metaWebhookEnvelopeSchema>;
