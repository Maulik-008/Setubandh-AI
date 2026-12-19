import { CHANNEL_TYPES } from './channels';
import {
  ATTACHMENT_STATUSES,
  CONVERSATION_STATUSES,
  MESSAGE_DIRECTIONS,
  MESSAGE_SENDER_TYPES,
  MESSAGE_STATUSES,
  type MessageStatus,
} from './enums';
import { normalisedContentSchema, type NormalisedContent } from './normalised';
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

// --- Inbox list (M1-20; requirements FR-INBOX-01..05, plan §4.4) --------------------------------

/** MVP 1 views. All = every open conversation the viewer may see. */
export const CONVERSATION_VIEWS = ['all', 'mine', 'unassigned', 'resolved'] as const;
export type ConversationView = (typeof CONVERSATION_VIEWS)[number];

export const CONVERSATION_SEARCH_MAX = 100;
export const CONVERSATION_PAGE_MAX = 100;

/** `GET /v1/conversations`; the same fields live in the web app's URL. */
export const conversationListQuerySchema = z
  .object({
    view: z.enum(CONVERSATION_VIEWS).default('all'),
    channelId: z.uuid().optional(),
    q: z
      .string()
      .trim()
      .max(CONVERSATION_SEARCH_MAX)
      .optional()
      .transform((v) => (v ? v : undefined)),
    limit: z.coerce.number().int().min(1).max(CONVERSATION_PAGE_MAX).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>;

/** `GET /v1/conversations/counts`: the view counts take the channel filter, not the search. */
export const conversationCountsQuerySchema = conversationListQuerySchema
  .pick({ channelId: true })
  .strict();
export type ConversationCountsQuery = z.infer<typeof conversationCountsQuerySchema>;

export const conversationListItemSchema = z.object({
  id: z.uuid(),
  status: z.enum(CONVERSATION_STATUSES),
  channel: z.object({ id: z.uuid(), type: z.enum(CHANNEL_TYPES), name: z.string() }),
  contact: z.object({ id: z.uuid(), name: z.string(), phone: z.string().nullable() }),
  assignee: z.object({ membershipId: z.uuid(), name: z.string() }).nullable(),
  lastMessagePreview: z.string().nullable(),
  lastActivityAt: z.iso.datetime(),
  unreadCount: z.number().int().min(0),
});
export type ConversationListItem = z.infer<typeof conversationListItemSchema>;

export const conversationListResponseSchema = z.object({
  data: z.array(conversationListItemSchema),
  nextCursor: z.string().nullable(),
});
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;

export const conversationCountsResponseSchema = z.object({
  all: z.number().int(),
  mine: z.number().int(),
  unassigned: z.number().int(),
  resolved: z.number().int(),
});
export type ConversationCountsResponse = z.infer<typeof conversationCountsResponseSchema>;

export const conversationParamsSchema = z.object({ id: z.uuid() }).strict();

// --- Thread (M1-21; requirements FR-INBOX-10..12, §12.2) -----------------------------------------

/** `GET /v1/conversations/:id/messages`: newest first, older pages through `cursor`. */
export const messageListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(CONVERSATION_PAGE_MAX).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();
export type MessageListQuery = z.infer<typeof messageListQuerySchema>;

/** The stored copy of a message's media; fetch it through `GET /v1/attachments/:id`. */
export const threadAttachmentSchema = z.object({
  id: z.uuid(),
  status: z.enum(ATTACHMENT_STATUSES),
  mime: z.string().nullable(),
  filename: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
});
export type ThreadAttachment = z.infer<typeof threadAttachmentSchema>;

export const threadMessageSchema = z.object({
  id: z.uuid(),
  direction: z.enum(MESSAGE_DIRECTIONS),
  senderType: z.enum(MESSAGE_SENDER_TYPES),
  /** The member who sent it, for agent messages ("who sent it" is never ambiguous). */
  sender: z.object({ membershipId: z.uuid(), name: z.string() }).nullable(),
  content: normalisedContentSchema,
  /** Delivery state of outbound messages; null for inbound. */
  status: z.enum(MESSAGE_STATUSES).nullable(),
  /** Why a send failed, in plain words (FR-INBOX-12). */
  error: z.object({ code: z.string(), text: z.string() }).nullable(),
  sentAt: z.iso.datetime(),
  attachment: threadAttachmentSchema.nullable(),
});
export type ThreadMessage = z.infer<typeof threadMessageSchema>;

export const messageListResponseSchema = z.object({
  data: z.array(threadMessageSchema),
  nextCursor: z.string().nullable(),
});
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
