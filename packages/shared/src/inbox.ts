import type { MessageStatus } from './enums';
import type { NormalisedContent } from './normalised';
import { z } from './zod';

// Inbox rules shared by the worker (M1-18) and the web app (M1-20, M1-21).

export const MESSAGE_PREVIEW_MAX = 120;

/** Shown for message types the inbox cannot display (requirements Appendix A). */
export const UNSUPPORTED_MESSAGE_TEXT = 'Message type not supported, open WhatsApp';

/**
 * The plain one-line text for the conversation list: the text or caption when there is one,
 * otherwise a short label. At most MESSAGE_PREVIEW_MAX characters, on one line.
 */
export function messagePreview(content: NormalisedContent): string {
  return clip(previewOf(content));
}

function previewOf(c: NormalisedContent): string {
  switch (c.type) {
    case 'text':
      return c.text;
    case 'image':
      return c.caption || 'Photo';
    case 'video':
      return c.caption || 'Video';
    case 'audio':
      return c.voice ? 'Voice message' : 'Audio';
    case 'document':
      return c.caption || (c.filename ? `Document: ${c.filename}` : 'Document');
    case 'sticker':
      return 'Sticker';
    case 'location':
      return c.name ? `Location: ${c.name}` : 'Location';
    case 'contacts':
      return c.contacts.length === 1 ? `Contact: ${c.contacts[0]!.name}` : 'Contacts';
    case 'reaction':
      return c.emoji ? `Reacted ${c.emoji}` : 'Removed a reaction';
    case 'interactive_reply':
      return c.title;
    case 'button':
      return c.text;
    case 'unsupported':
      return UNSUPPORTED_MESSAGE_TEXT;
  }
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line); // never cut an emoji in half
  return chars.length <= MESSAGE_PREVIEW_MAX
    ? line
    : `${chars.slice(0, MESSAGE_PREVIEW_MAX - 1).join('')}…`;
}

/** Reactions change the preview but are not counted as unread (M1-18 spec). */
export const countsAsUnread = (content: NormalisedContent): boolean => content.type !== 'reaction';

/** Content types whose media the worker downloads into an attachment. */
export const MEDIA_CONTENT_TYPES = ['image', 'video', 'audio', 'document', 'sticker'] as const;
export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number];
export type MediaContent = Extract<NormalisedContent, { type: MediaContentType }>;

export const isMediaContent = (content: NormalisedContent): content is MediaContent =>
  (MEDIA_CONTENT_TYPES as readonly string[]).includes(content.type);

const STATUS_RANK: Record<Exclude<MessageStatus, 'failed'>, number> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/**
 * Statuses only move forward: queued → sent → delivered → read (requirements §10.4). `failed` is
 * recorded from any state before read; nothing leaves `failed`. Returns the new status, or null
 * when the incoming one is stale and must be ignored.
 */
export function nextMessageStatus(
  current: MessageStatus | null,
  incoming: MessageStatus,
): MessageStatus | null {
  if (current === 'failed') return null;
  if (incoming === 'failed') return current === 'read' ? null : 'failed';
  if (current === null) return incoming;
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : null;
}

/** `GET /v1/attachments/:id` (M1-18). */
export const attachmentParamsSchema = z.object({ id: z.uuid() }).strict();

export const attachmentUrlResponseSchema = z.object({
  url: z.url(),
  mime: z.string(),
  kind: z.enum(MEDIA_CONTENT_TYPES),
  filename: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative(),
});
export type AttachmentUrlResponse = z.infer<typeof attachmentUrlResponseSchema>;
