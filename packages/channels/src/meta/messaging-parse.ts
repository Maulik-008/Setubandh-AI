import {
  messagingEnvelopeSchema,
  messagingItemSchema,
  type MessagingChannel,
  type MessagingEvent,
  type MessagingItem,
  type NormalisedContent,
} from '@setubandh/shared';
import { zodReason } from './parse-reason';

// Messenger and Instagram webhooks → normalised events (M1-25; requirements §10.4, plan §4.4).
// Both channels deliver `entry[].messaging[]` items of the same shape. Pure: no database, no
// queue. Never throws on Meta's data: a part that fails validation becomes a `parse_error` and the
// rest of the batch is still parsed.

type EventOf<K extends MessagingEvent['kind']> = Extract<MessagingEvent, { kind: K }>;
type Message = NonNullable<MessagingItem['message']>;
type Attachment = NonNullable<Message['attachments']>[number];

const OBJECT: Record<MessagingChannel, 'page' | 'instagram'> = {
  messenger: 'page',
  instagram: 'instagram',
};

const iso = (ms: number) => new Date(ms).toISOString();

export function parseMessengerWebhook(payload: unknown): MessagingEvent[] {
  return parseMessagingWebhook('messenger', payload);
}

export function parseInstagramWebhook(payload: unknown): MessagingEvent[] {
  return parseMessagingWebhook('instagram', payload);
}

function parseMessagingWebhook(channel: MessagingChannel, payload: unknown): MessagingEvent[] {
  const envelope = messagingEnvelopeSchema.safeParse(payload);
  if (!envelope.success || envelope.data.object !== OBJECT[channel]) {
    return [
      {
        kind: 'parse_error',
        channel,
        assetId: null,
        part: 'envelope',
        reason: envelope.success
          ? `unexpected object ${envelope.data.object}`
          : zodReason(envelope.error),
      },
    ];
  }
  const events: MessagingEvent[] = [];
  for (const entry of envelope.data.entry) {
    const assetId = entry.id ?? null;
    for (const raw of entry.messaging ?? []) {
      const item = messagingItemSchema.safeParse(raw);
      if (!item.success) {
        events.push({
          kind: 'parse_error',
          channel,
          assetId,
          part: 'messaging',
          reason: zodReason(item.error),
        });
        continue;
      }
      events.push(...parseItem(channel, assetId, item.data));
    }
  }
  return events;
}

function parseItem(
  channel: MessagingChannel,
  assetId: string | null,
  item: MessagingItem,
): MessagingEvent[] {
  const base = { channel, assetId };
  const timestamp = iso(item.timestamp);
  const customerMessage = (
    externalId: string,
    content: NormalisedContent,
    replyToExternalId: string | null = null,
  ): EventOf<'message'> => ({
    kind: 'message',
    ...base,
    externalId,
    from: item.sender.id,
    timestamp,
    replyToExternalId,
    content,
  });

  const { message } = item;
  if (message) {
    // A message the customer deleted (Instagram): nothing to show.
    if (message.is_deleted) return [];
    const replyTo = message.reply_to?.mid ?? null;
    const parts = messageContents(channel, message);
    if (message.is_echo) {
      return parts.map((content, i) => ({
        kind: 'echo',
        ...base,
        externalId: partId(message.mid, i),
        to: item.recipient.id,
        appId: message.app_id ?? null,
        timestamp,
        replyToExternalId: replyTo,
        content,
      }));
    }
    return parts.map((content, i) => customerMessage(partId(message.mid, i), content, replyTo));
  }

  if (item.postback) {
    const { postback } = item;
    return [
      customerMessage(postback.mid ?? `postback:${item.sender.id}:${item.timestamp}`, {
        type: 'button',
        text: postback.title ?? postback.payload,
        payload: postback.payload,
      }),
    ];
  }

  if (item.reaction) {
    const { reaction } = item;
    return [
      // A reaction has no id of its own: one per customer, message and moment.
      customerMessage(`reaction:${reaction.mid}:${item.sender.id}:${item.timestamp}`, {
        type: 'reaction',
        emoji: reaction.action === 'react' ? (reaction.emoji ?? reaction.reaction ?? null) : null,
        reactedToExternalId: reaction.mid,
      }),
    ];
  }

  if (item.delivery) {
    return [
      {
        kind: 'delivery',
        ...base,
        customer: item.sender.id,
        externalIds: item.delivery.mids ?? [],
        watermark: item.delivery.watermark === undefined ? null : iso(item.delivery.watermark),
      },
    ];
  }

  if (item.read) {
    return [
      {
        kind: 'read',
        ...base,
        customer: item.sender.id,
        externalId: item.read.mid ?? null,
        watermark: item.read.watermark === undefined ? null : iso(item.read.watermark),
      },
    ];
  }

  // Opt-ins, referrals, handovers…: not handled in MVP 1. Keys only (no values) in the reason.
  const keys = Object.keys(item)
    .filter((k) => !['sender', 'recipient', 'timestamp'].includes(k))
    .sort();
  return [
    { kind: 'parse_error', ...base, part: 'messaging', reason: `unhandled ${keys.join(',')}` },
  ];
}

/** One message may carry several attachments: the first keeps Meta's id, the rest get `#n`. */
const partId = (mid: string, index: number) => (index === 0 ? mid : `${mid}#${index}`);

function messageContents(channel: MessagingChannel, m: Message): NormalisedContent[] {
  const unsupported = (originalType: string): NormalisedContent => ({
    type: 'unsupported',
    originalType,
    channel,
  });
  if (m.is_unsupported) return [unsupported('unsupported')];
  if (m.reply_to?.story) {
    return [
      {
        type: 'story_reply',
        text: m.text ?? '',
        storyUrl: m.reply_to.story.url ?? null,
        storyId: m.reply_to.story.id ?? null,
      },
    ];
  }
  if (m.quick_reply) {
    return [
      { type: 'button', text: m.text ?? m.quick_reply.payload, payload: m.quick_reply.payload },
    ];
  }
  if (m.attachments && m.attachments.length > 0) {
    return m.attachments.map((a) => attachmentContent(a) ?? unsupported(a.type));
  }
  if (m.text !== undefined) return [{ type: 'text', text: m.text }];
  return [unsupported('empty')];
}

/** Media keeps Meta's CDN URL as its id: the media job downloads it (no Graph lookup). */
function attachmentContent(a: Attachment): NormalisedContent | null {
  const url = a.payload?.url;
  const media = url ? { id: url, mime: null, sha256: null } : null;
  switch (a.type) {
    case 'image':
      if (!media) return null;
      return a.payload?.sticker_id !== undefined
        ? { type: 'sticker', media, animated: false }
        : { type: 'image', media, caption: null };
    case 'video':
      return media ? { type: 'video', media, caption: null } : null;
    case 'audio':
      return media ? { type: 'audio', media, voice: false } : null;
    case 'file':
      return media ? { type: 'document', media, caption: null, filename: null } : null;
    case 'story_mention':
      return { type: 'story_mention', storyUrl: url ?? null };
    case 'share':
    case 'ig_reel':
    case 'reel':
    case 'fallback':
      return { type: 'shared_post', url: url ?? null, title: a.payload?.title ?? null };
    default:
      return null;
  }
}
