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

// --- Graph API responses (M1-16, M1-17). Validated before use: Meta's data is input (rule 2). ---

/** Meta's error body: `{ error: { message, type, code, error_subcode, fbtrace_id, ... } }`. */
export const graphErrorSchema = z.object({
  error: z.looseObject({
    message: z.string().optional(),
    type: z.string().optional(),
    code: z.number().optional(),
    error_subcode: z.number().optional(),
    fbtrace_id: z.string().optional(),
    error_user_title: z.string().optional(),
    error_user_msg: z.string().optional(),
    error_data: z.looseObject({ details: z.string().optional() }).optional(),
  }),
});

/** `GET /oauth/access_token`: the business integration system user token. */
export const graphTokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
});

/** `GET /{phone-number-id}?fields=…`. */
export const graphPhoneNumberSchema = z.looseObject({
  id: z.string().optional(),
  display_phone_number: z.string().optional(),
  verified_name: z.string().optional(),
  quality_rating: z.string().optional(),
  messaging_limit_tier: z.string().optional(),
});

/** One page of `GET /{waba-id}/message_templates`. */
export const graphTemplatePageSchema = z.looseObject({
  data: z.array(
    z.looseObject({
      id: z.string().optional(),
      name: z.string().min(1),
      language: z.string().min(1),
      category: z.string().optional(),
      status: z.string().optional(),
      components: z.array(z.looseObject({})).optional(),
      quality_score: z.looseObject({ score: z.string().optional() }).optional(),
      rejected_reason: z.string().optional(),
    }),
  ),
  paging: z
    .looseObject({
      cursors: z.looseObject({ after: z.string().optional() }).optional(),
      next: z.string().optional(),
    })
    .optional(),
});

/** `{ success: true }` answers (register, subscribed_apps, mark as read). */
export const graphSuccessSchema = z.looseObject({ success: z.boolean() });

/**
 * `GET /debug_token` (M1-26 daily check): what Meta knows about a token. `expires_at` is a Unix
 * time in seconds, 0 for a token that does not expire.
 */
export const graphDebugTokenSchema = z.looseObject({
  data: z.looseObject({
    is_valid: z.boolean(),
    expires_at: z.number().optional(),
    scopes: z.array(z.string()).optional(),
  }),
});

/** `GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username}` (M1-24). */
export const graphManagedPagesSchema = z.looseObject({
  data: z.array(
    z.looseObject({
      id: z.string().min(1),
      name: z.string().optional(),
      access_token: z.string().optional(),
      instagram_business_account: z
        .looseObject({ id: z.string().min(1), username: z.string().optional() })
        .optional(),
    }),
  ),
  paging: z
    .looseObject({
      cursors: z.looseObject({ after: z.string().optional() }).optional(),
      next: z.string().optional(),
    })
    .optional(),
});
