import {
  metaWebhookEnvelopeSchema,
  waAccountUpdateValueSchema,
  waInboundMessageSchema,
  waMessagesValueSchema,
  waQualityValueSchema,
  waStatusSchema,
  waTemplateStatusValueSchema,
  type NormalisedContent,
  type NormalisedEvent,
  type WaInboundMessage,
  type z,
} from '@setubandh/shared';
import { mapWhatsAppErrorCode } from './errors';

// WhatsApp webhook → normalised events (M1-17; requirements §10.4, Appendix A). Pure: no
// database, no queue. Never throws on Meta's data: a part that fails validation becomes a
// `parse_error` event and the rest of the batch is still parsed.

type EventOf<K extends NormalisedEvent['kind']> = Extract<NormalisedEvent, { kind: K }>;

const iso = (unixSeconds: string) => new Date(Number(unixSeconds) * 1000).toISOString();

/** First line of a Zod failure, without the offending values (they may be customer data). */
const reasonOf = (error: z.ZodError) => {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || '(root)'}: ${issue.code}` : 'invalid';
};

export function parseWhatsAppWebhook(payload: unknown): NormalisedEvent[] {
  const envelope = metaWebhookEnvelopeSchema.safeParse(payload);
  if (!envelope.success || envelope.data.object !== 'whatsapp_business_account') {
    return [
      {
        kind: 'parse_error',
        channel: 'whatsapp',
        phoneNumberId: null,
        part: 'envelope',
        reason: envelope.success
          ? `unexpected object ${envelope.data.object}`
          : reasonOf(envelope.error),
      },
    ];
  }
  const events: NormalisedEvent[] = [];
  for (const entry of envelope.data.entry) {
    for (const change of entry.changes ?? []) {
      events.push(...parseChange(change.field, change.value, entry.id ?? null));
    }
  }
  return events;
}

function parseChange(
  field: string | undefined,
  value: unknown,
  entryId: string | null,
): NormalisedEvent[] {
  const phoneNumberId = (value as { metadata?: { phone_number_id?: unknown } } | undefined)
    ?.metadata?.phone_number_id;
  const base = {
    channel: 'whatsapp' as const,
    phoneNumberId: typeof phoneNumberId === 'string' ? phoneNumberId : null,
  };
  const changeError = (reason: string): EventOf<'parse_error'> => ({
    kind: 'parse_error',
    ...base,
    part: 'change',
    reason: `${field ?? 'unknown'}: ${reason}`,
  });

  switch (field) {
    case 'messages': {
      const parsed = waMessagesValueSchema.safeParse(value);
      if (!parsed.success) return [changeError(reasonOf(parsed.error))];
      const v = parsed.data;
      const names = new Map(
        (v.contacts ?? []).flatMap((c) => (c.wa_id ? [[c.wa_id, c.profile?.name ?? null]] : [])),
      );
      const events: NormalisedEvent[] = [];
      for (const raw of v.messages ?? []) {
        const message = waInboundMessageSchema.safeParse(raw);
        events.push(
          message.success
            ? toMessageEvent(message.data, names.get(message.data.from) ?? null, base)
            : { kind: 'parse_error', ...base, part: 'message', reason: reasonOf(message.error) },
        );
      }
      for (const raw of v.statuses ?? []) {
        const status = waStatusSchema.safeParse(raw);
        if (!status.success) {
          events.push({
            kind: 'parse_error',
            ...base,
            part: 'status',
            reason: reasonOf(status.error),
          });
          continue;
        }
        const s = status.data;
        const code = s.errors?.[0]?.code;
        events.push({
          kind: 'status',
          ...base,
          externalId: s.id,
          status: s.status,
          timestamp: iso(s.timestamp),
          recipient: s.recipient_id,
          error: s.status === 'failed' ? mapWhatsAppErrorCode(code ?? 0) : null,
        });
      }
      return events;
    }
    case 'message_template_status_update': {
      const parsed = waTemplateStatusValueSchema.safeParse(value);
      if (!parsed.success) return [changeError(reasonOf(parsed.error))];
      const v = parsed.data;
      return [
        {
          kind: 'template_status',
          ...base,
          wabaId: entryId,
          templateId: v.message_template_id ?? null,
          name: v.message_template_name,
          language: v.message_template_language,
          status: v.event,
          reason: v.reason && v.reason !== 'NONE' ? v.reason : null,
        },
      ];
    }
    case 'phone_number_quality_update': {
      const parsed = waQualityValueSchema.safeParse(value);
      if (!parsed.success) return [changeError(reasonOf(parsed.error))];
      return [
        {
          kind: 'quality_update',
          ...base,
          displayNumber: parsed.data.display_phone_number ?? null,
          event: parsed.data.event,
          currentLimit: parsed.data.current_limit ?? null,
        },
      ];
    }
    case 'account_update': {
      const parsed = waAccountUpdateValueSchema.safeParse(value);
      if (!parsed.success) return [changeError(reasonOf(parsed.error))];
      return [
        {
          kind: 'account_update',
          ...base,
          event: parsed.data.event,
          banState: parsed.data.ban_info?.waba_ban_state ?? null,
          restrictions: (parsed.data.restriction_info ?? []).map((r) => ({
            type: r.restriction_type,
            expiresAt: r.expiration ?? null,
          })),
        },
      ];
    }
    default:
      // Fields we do not subscribe to or use yet produce no events.
      return [];
  }
}

function toMessageEvent(
  m: WaInboundMessage,
  profileName: string | null,
  base: { channel: 'whatsapp'; phoneNumberId: string | null },
): EventOf<'message'> {
  return {
    kind: 'message',
    ...base,
    externalId: m.id,
    from: m.from,
    profileName,
    timestamp: iso(m.timestamp),
    replyToExternalId: m.context?.id ?? null,
    content: toContent(m),
  };
}

const unsupported = (originalType: string): NormalisedContent => ({
  type: 'unsupported',
  originalType,
});

function toContent(m: WaInboundMessage): NormalisedContent {
  const media = (part: NonNullable<WaInboundMessage['image']>) => ({
    id: part.id,
    mime: part.mime_type ?? null,
    sha256: part.sha256 ?? null,
  });
  switch (m.type) {
    case 'text':
      return m.text ? { type: 'text', text: m.text.body } : unsupported(m.type);
    case 'image':
      return m.image
        ? { type: 'image', media: media(m.image), caption: m.image.caption ?? null }
        : unsupported(m.type);
    case 'video':
      return m.video
        ? { type: 'video', media: media(m.video), caption: m.video.caption ?? null }
        : unsupported(m.type);
    case 'audio':
      return m.audio
        ? { type: 'audio', media: media(m.audio), voice: m.audio.voice ?? false }
        : unsupported(m.type);
    case 'document':
      return m.document
        ? {
            type: 'document',
            media: media(m.document),
            caption: m.document.caption ?? null,
            filename: m.document.filename ?? null,
          }
        : unsupported(m.type);
    case 'sticker':
      return m.sticker
        ? { type: 'sticker', media: media(m.sticker), animated: m.sticker.animated ?? false }
        : unsupported(m.type);
    case 'location':
      return m.location
        ? {
            type: 'location',
            latitude: m.location.latitude,
            longitude: m.location.longitude,
            name: m.location.name ?? null,
            address: m.location.address ?? null,
          }
        : unsupported(m.type);
    case 'contacts':
      return m.contacts
        ? {
            type: 'contacts',
            contacts: m.contacts.map((c) => ({
              name:
                c.name?.formatted_name ??
                ([c.name?.first_name, c.name?.last_name].filter(Boolean).join(' ') || ''),
              phones: (c.phones ?? []).flatMap((p) => (p.phone ? [p.phone] : [])),
            })),
          }
        : unsupported(m.type);
    case 'reaction':
      return m.reaction
        ? {
            type: 'reaction',
            emoji: m.reaction.emoji ? m.reaction.emoji : null,
            reactedToExternalId: m.reaction.message_id,
          }
        : unsupported(m.type);
    case 'interactive': {
      const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
      if (!m.interactive || !reply) return unsupported(m.type);
      return {
        type: 'interactive_reply',
        kind: m.interactive.button_reply ? 'button' : 'list',
        replyId: reply.id,
        title: reply.title,
        description: m.interactive.list_reply?.description ?? null,
      };
    }
    case 'button':
      return m.button
        ? { type: 'button', text: m.button.text, payload: m.button.payload ?? null }
        : unsupported(m.type);
    // `order`, `system`, `unsupported` (Meta's own) and anything new.
    default:
      return unsupported(m.type);
  }
}
