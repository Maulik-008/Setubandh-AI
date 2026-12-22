import { z } from './zod';

// Normalised events (M1-17; requirements Appendix A, plan §4.4). Every channel adapter turns its
// webhooks into these, so the inbox shows every channel the same way. M1-18 stores them.

/** Media as the channel announced it; M1-18 downloads it and swaps in an `attachmentId`. */
export const mediaRefSchema = z.object({
  id: z.string(),
  mime: z.string().nullable(),
  sha256: z.string().nullable(),
});
export type MediaRef = z.infer<typeof mediaRefSchema>;

/** Message content, extending Appendix A where WhatsApp needs more. */
export const normalisedContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), media: mediaRefSchema, caption: z.string().nullable() }),
  z.object({ type: z.literal('video'), media: mediaRefSchema, caption: z.string().nullable() }),
  z.object({ type: z.literal('audio'), media: mediaRefSchema, voice: z.boolean() }),
  z.object({
    type: z.literal('document'),
    media: mediaRefSchema,
    caption: z.string().nullable(),
    filename: z.string().nullable(),
  }),
  z.object({ type: z.literal('sticker'), media: mediaRefSchema, animated: z.boolean() }),
  z.object({
    type: z.literal('location'),
    latitude: z.number(),
    longitude: z.number(),
    name: z.string().nullable(),
    address: z.string().nullable(),
  }),
  z.object({
    type: z.literal('contacts'),
    contacts: z.array(z.object({ name: z.string(), phones: z.array(z.string()) })),
  }),
  z.object({
    type: z.literal('reaction'),
    /** `null` when the customer removed their reaction. */
    emoji: z.string().nullable(),
    reactedToExternalId: z.string(),
  }),
  z.object({
    type: z.literal('interactive_reply'),
    kind: z.enum(['button', 'list']),
    replyId: z.string(),
    title: z.string(),
    description: z.string().nullable(),
  }),
  /** A quick-reply button on a template the business sent. */
  z.object({ type: z.literal('button'), text: z.string(), payload: z.string().nullable() }),
  /**
   * A WhatsApp template the team sent (M1-22). `text` is what the customer read, kept so the
   * thread does not depend on the template still existing.
   */
  z.object({
    type: z.literal('template'),
    name: z.string(),
    language: z.string(),
    text: z.string(),
    variables: z.array(z.string()),
  }),
  /**
   * A system event in the thread (M1-23): assignment and status changes. Names are kept as they
   * were, so the thread reads the same after a member is renamed or removed. `actorName` null on
   * `reopened` means a new customer message reopened it.
   */
  z.object({
    type: z.literal('system'),
    event: z.enum(['assigned', 'unassigned', 'resolved', 'reopened']),
    actorName: z.string().nullable(),
    assigneeName: z.string().nullable(),
  }),
  /**
   * An Instagram reply to the business's story (M1-25). `storyUrl` is Meta's CDN link, which
   * expires; it is shown as "View story" while it works.
   */
  z.object({
    type: z.literal('story_reply'),
    text: z.string(),
    storyUrl: z.string().nullable(),
    storyId: z.string().nullable(),
  }),
  /** The customer mentioned the business in their Instagram story (M1-25). */
  z.object({ type: z.literal('story_mention'), storyUrl: z.string().nullable() }),
  /** A post, reel or link the customer shared (Instagram share, Messenger fallback; M1-25). */
  z.object({
    type: z.literal('shared_post'),
    url: z.string().nullable(),
    title: z.string().nullable(),
  }),
  /**
   * Shown as "Message type not supported, open WhatsApp" (or Messenger, Instagram). Rows stored
   * before M1-25 have no channel: they are WhatsApp.
   */
  z.object({
    type: z.literal('unsupported'),
    originalType: z.string(),
    channel: z.enum(['whatsapp', 'messenger', 'instagram']).default('whatsapp'),
  }),
]);
export type NormalisedContent = z.infer<typeof normalisedContentSchema>;
export type NormalisedContentType = NormalisedContent['type'];

export const MESSAGE_DELIVERY_STATUSES = ['sent', 'delivered', 'read', 'failed'] as const;
export type MessageDeliveryStatus = (typeof MESSAGE_DELIVERY_STATUSES)[number];

/** What a channel error means for the agent and the channel (M1-17 mapping table). */
export const mappedChannelErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
  channelState: z.enum(['unchanged', 'needs_attention']),
  /** `no`: do not retry; `later`: the agent may retry later; `backoff`: the worker retries with backoff; `once`: retry once. */
  retry: z.enum(['no', 'later', 'backoff', 'once']),
});
export type MappedChannelError = z.infer<typeof mappedChannelErrorSchema>;

const base = { channel: z.literal('whatsapp'), phoneNumberId: z.string().nullable() };

export const normalisedEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('message'),
    ...base,
    externalId: z.string(),
    from: z.string(),
    profileName: z.string().nullable(),
    timestamp: z.iso.datetime(),
    replyToExternalId: z.string().nullable(),
    content: normalisedContentSchema,
  }),
  z.object({
    kind: z.literal('status'),
    ...base,
    externalId: z.string(),
    status: z.enum(MESSAGE_DELIVERY_STATUSES),
    timestamp: z.iso.datetime(),
    recipient: z.string(),
    error: mappedChannelErrorSchema.nullable(),
  }),
  z.object({
    kind: z.literal('template_status'),
    ...base,
    /** The WhatsApp Business Account the template belongs to (the webhook entry id). */
    wabaId: z.string().nullable(),
    templateId: z.string().nullable(),
    name: z.string(),
    language: z.string(),
    status: z.string(),
    reason: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('quality_update'),
    ...base,
    displayNumber: z.string().nullable(),
    /** Meta's event: FLAGGED, UNFLAGGED, UPGRADE, DOWNGRADE, ONBOARDING. */
    event: z.string(),
    currentLimit: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('account_update'),
    ...base,
    event: z.string(),
    /** e.g. DISABLE, REINSTATE, SCHEDULE_FOR_DISABLE. */
    banState: z.string().nullable(),
    restrictions: z.array(z.object({ type: z.string(), expiresAt: z.string().nullable() })),
  }),
  /** A part of a delivery that failed validation; the rest of the batch is still parsed. */
  z.object({
    kind: z.literal('parse_error'),
    ...base,
    part: z.enum(['envelope', 'change', 'message', 'status']),
    reason: z.string(),
  }),
]);
export type NormalisedEvent = z.infer<typeof normalisedEventSchema>;

// --- WhatsApp webhook parts (validated before normalising; Meta's data is input, rule 2) ---

const waMedia = z.looseObject({
  id: z.string(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  caption: z.string().optional(),
  filename: z.string().optional(),
  voice: z.boolean().optional(),
  animated: z.boolean().optional(),
});

/** One entry of `value.messages[]`. */
export const waInboundMessageSchema = z.looseObject({
  from: z.string().min(1),
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  type: z.string().min(1),
  context: z.looseObject({ id: z.string().optional(), from: z.string().optional() }).optional(),
  text: z.looseObject({ body: z.string() }).optional(),
  image: waMedia.optional(),
  video: waMedia.optional(),
  audio: waMedia.optional(),
  document: waMedia.optional(),
  sticker: waMedia.optional(),
  location: z
    .looseObject({
      latitude: z.number(),
      longitude: z.number(),
      name: z.string().optional(),
      address: z.string().optional(),
    })
    .optional(),
  contacts: z
    .array(
      z.looseObject({
        name: z
          .looseObject({
            formatted_name: z.string().optional(),
            first_name: z.string().optional(),
            last_name: z.string().optional(),
          })
          .optional(),
        phones: z
          .array(z.looseObject({ phone: z.string().optional(), wa_id: z.string().optional() }))
          .optional(),
      }),
    )
    .optional(),
  reaction: z.looseObject({ message_id: z.string(), emoji: z.string().optional() }).optional(),
  interactive: z
    .looseObject({
      type: z.string(),
      button_reply: z.looseObject({ id: z.string(), title: z.string() }).optional(),
      list_reply: z
        .looseObject({ id: z.string(), title: z.string(), description: z.string().optional() })
        .optional(),
    })
    .optional(),
  button: z.looseObject({ text: z.string(), payload: z.string().optional() }).optional(),
});
export type WaInboundMessage = z.infer<typeof waInboundMessageSchema>;

/** One entry of `value.statuses[]`. */
export const waStatusSchema = z.looseObject({
  id: z.string().min(1),
  status: z.enum(MESSAGE_DELIVERY_STATUSES),
  timestamp: z.string().regex(/^\d+$/),
  recipient_id: z.string().min(1),
  errors: z
    .array(
      z.looseObject({
        code: z.number(),
        title: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

/** `value` of a `messages` change. */
export const waMessagesValueSchema = z.looseObject({
  metadata: z
    .looseObject({
      phone_number_id: z.string().optional(),
      display_phone_number: z.string().optional(),
    })
    .optional(),
  contacts: z
    .array(
      z.looseObject({
        wa_id: z.string().optional(),
        profile: z.looseObject({ name: z.string().optional() }).optional(),
      }),
    )
    .optional(),
  messages: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
});

export const waTemplateStatusValueSchema = z.looseObject({
  event: z.string(),
  message_template_id: z.union([z.string(), z.number()]).transform(String).optional(),
  message_template_name: z.string(),
  message_template_language: z.string(),
  reason: z.string().nullable().optional(),
});

export const waQualityValueSchema = z.looseObject({
  display_phone_number: z.string().optional(),
  event: z.string(),
  current_limit: z.string().optional(),
});

export const waAccountUpdateValueSchema = z.looseObject({
  event: z.string(),
  ban_info: z.looseObject({ waba_ban_state: z.string().optional() }).optional(),
  restriction_info: z
    .array(z.looseObject({ restriction_type: z.string(), expiration: z.string().optional() }))
    .optional(),
});

/** `POST /{phone-number-id}/messages`. */
export const graphSendResponseSchema = z.looseObject({
  messages: z.array(z.looseObject({ id: z.string() })).min(1),
});

/** `POST /{phone-number-id}/media`. */
export const graphMediaUploadSchema = z.looseObject({ id: z.string().min(1) });
