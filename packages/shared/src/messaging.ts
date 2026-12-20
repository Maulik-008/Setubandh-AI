import { normalisedContentSchema } from './normalised';
import { z } from './zod';

// Messenger and Instagram webhooks → normalised events (M1-25; requirements §10.4). WhatsApp keeps
// its own union (`normalisedEventSchema`): these channels address customers by page-scoped id,
// report reads as watermarks and send echoes, so their events differ.

export const MESSAGING_CHANNELS = ['messenger', 'instagram'] as const;
export type MessagingChannel = (typeof MESSAGING_CHANNELS)[number];

const base = {
  channel: z.enum(MESSAGING_CHANNELS),
  /** The webhook `entry.id`: the Page id (Messenger) or Instagram account id (the channel's `external_id`). */
  assetId: z.string().nullable(),
};

const messageFields = {
  externalId: z.string(),
  timestamp: z.iso.datetime(),
  replyToExternalId: z.string().nullable(),
  content: normalisedContentSchema,
};

export const messagingEventSchema = z.discriminatedUnion('kind', [
  /** The customer wrote, tapped a button or reacted. `from` is their page-scoped id (PSID / IGSID). */
  z.object({ kind: z.literal('message'), ...base, from: z.string(), ...messageFields }),
  /**
   * The Page sent a message. `appId` is the app that sent it: null when a person typed it in
   * Meta's own inbox (stored as "Sent outside Orbit"); this app's id for its own sends (skipped).
   */
  z.object({
    kind: z.literal('echo'),
    ...base,
    to: z.string(),
    appId: z.string().nullable(),
    ...messageFields,
  }),
  /** Messenger: the listed messages (and everything before `watermark`) reached the customer. */
  z.object({
    kind: z.literal('delivery'),
    ...base,
    customer: z.string(),
    externalIds: z.array(z.string()),
    watermark: z.iso.datetime().nullable(),
  }),
  /** The customer read: up to `watermark` (Messenger) or the message `externalId` (Instagram). */
  z.object({
    kind: z.literal('read'),
    ...base,
    customer: z.string(),
    externalId: z.string().nullable(),
    watermark: z.iso.datetime().nullable(),
  }),
  /** A part of a delivery that failed validation; the rest of the batch is still parsed. */
  z.object({
    kind: z.literal('parse_error'),
    ...base,
    part: z.enum(['envelope', 'entry', 'messaging']),
    reason: z.string(),
  }),
]);
export type MessagingEvent = z.infer<typeof messagingEventSchema>;

// --- Webhook parts (validated before normalising; Meta's data is input, rule 2) ---

const attachmentSchema = z.looseObject({
  type: z.string(),
  payload: z
    .looseObject({
      url: z.string().optional(),
      title: z.string().optional(),
      sticker_id: z.union([z.string(), z.number()]).optional(),
    })
    .nullable()
    .optional(),
});

/** One entry of `entry[].messaging[]`, for both `page` and `instagram` deliveries. */
export const messagingItemSchema = z.looseObject({
  sender: z.looseObject({ id: z.string().min(1) }),
  recipient: z.looseObject({ id: z.string().min(1) }),
  /** Milliseconds since the epoch. */
  timestamp: z.number().int().nonnegative(),
  message: z
    .looseObject({
      mid: z.string().min(1),
      text: z.string().optional(),
      is_echo: z.boolean().optional(),
      app_id: z.union([z.string(), z.number()]).transform(String).optional(),
      is_deleted: z.boolean().optional(),
      is_unsupported: z.boolean().optional(),
      quick_reply: z.looseObject({ payload: z.string() }).optional(),
      reply_to: z
        .looseObject({
          mid: z.string().optional(),
          story: z
            .looseObject({ url: z.string().optional(), id: z.string().optional() })
            .optional(),
        })
        .optional(),
      attachments: z.array(attachmentSchema).optional(),
    })
    .optional(),
  postback: z
    .looseObject({ mid: z.string().optional(), title: z.string().optional(), payload: z.string() })
    .optional(),
  reaction: z
    .looseObject({
      mid: z.string().min(1),
      action: z.enum(['react', 'unreact']),
      reaction: z.string().optional(),
      emoji: z.string().optional(),
    })
    .optional(),
  delivery: z
    .looseObject({ mids: z.array(z.string()).optional(), watermark: z.number().optional() })
    .optional(),
  read: z.looseObject({ watermark: z.number().optional(), mid: z.string().optional() }).optional(),
});
export type MessagingItem = z.infer<typeof messagingItemSchema>;

export const messagingEnvelopeSchema = z.looseObject({
  object: z.enum(['page', 'instagram']),
  entry: z.array(
    z.looseObject({ id: z.string().optional(), messaging: z.array(z.unknown()).optional() }),
  ),
});

// --- Graph API responses ---

/** `POST /{page-id}/messages`. */
export const graphMessagingSendSchema = z.looseObject({
  recipient_id: z.string().optional(),
  message_id: z.string().min(1),
});

/** `POST /{page-id}/message_attachments`. */
export const graphAttachmentUploadSchema = z.looseObject({ attachment_id: z.string().min(1) });

/** `GET /{psid}` (Messenger) or `GET /{igsid}` (Instagram) with the Page token. */
export const graphMessagingProfileSchema = z.looseObject({
  name: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});
