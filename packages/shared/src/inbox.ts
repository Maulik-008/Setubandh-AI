import { CHANNEL_STATUSES, CHANNEL_TYPES } from './channels';
import {
  ATTACHMENT_STATUSES,
  CONVERSATION_STATUSES,
  MESSAGE_DIRECTIONS,
  MESSAGE_SENDER_TYPES,
  MESSAGE_STATUSES,
  type MessageStatus,
} from './enums';
import { normalisedContentSchema, type NormalisedContent } from './normalised';
import { templateVariableSchema } from './templates';
import { z } from './zod';

// Inbox rules shared by the worker (M1-18) and the web app (M1-20, M1-21).

export const MESSAGE_PREVIEW_MAX = 120;

const CHANNEL_APP = {
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
} as const;

/**
 * Shown for message types the inbox cannot display (requirements Appendix A), e.g. "Message type
 * not supported, open Messenger": names the app where the message can be seen.
 */
export const unsupportedMessageText = (channel: keyof typeof CHANNEL_APP): string =>
  `Message type not supported, open ${CHANNEL_APP[channel]}`;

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
    case 'template':
      return c.text;
    case 'system':
      return SYSTEM_EVENT_PREVIEW[c.event];
    case 'story_reply':
      return c.text || 'Replied to your story';
    case 'story_mention':
      return 'Mentioned you in their story';
    case 'shared_post':
      return c.title ? `Shared: ${c.title}` : 'Shared a post';
    case 'unsupported':
      return unsupportedMessageText(c.channel);
  }
}

/** System events never become the list preview; this is only for completeness (M1-23). */
const SYSTEM_EVENT_PREVIEW = {
  assigned: 'Assigned',
  unassigned: 'Unassigned',
  resolved: 'Resolved',
  reopened: 'Reopened',
} as const;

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
  channel: z.object({
    id: z.uuid(),
    type: z.enum(CHANNEL_TYPES),
    name: z.string(),
    /** M1-26: a disconnected channel's conversations are read-only. */
    status: z.enum(CHANNEL_STATUSES),
  }),
  contact: z.object({ id: z.uuid(), name: z.string(), phone: z.string().nullable() }),
  assignee: z.object({ membershipId: z.uuid(), name: z.string() }).nullable(),
  lastMessagePreview: z.string().nullable(),
  lastActivityAt: z.iso.datetime(),
  unreadCount: z.number().int().min(0),
  /** End of the 24-hour messaging window; null until the customer has written (M1-22). */
  windowExpiresAt: z.iso.datetime().nullable(),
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

// --- Ownership and status (M1-23; FR-INBOX-40, 41) ---------------------------------------------

/** MVP 1 statuses a member can set; Pending and Snoozed are M6. */
export const SETTABLE_CONVERSATION_STATUSES = ['open', 'resolved'] as const;

/** `PATCH /v1/conversations/:id`: resolve or reopen. */
export const updateConversationRequestSchema = z
  .object({ status: z.enum(SETTABLE_CONVERSATION_STATUSES) })
  .strict();
export type UpdateConversationRequest = z.infer<typeof updateConversationRequestSchema>;

/** `POST /v1/conversations/:id/assign`: a member, or null to unassign. */
export const assignConversationRequestSchema = z
  .object({ membershipId: z.uuid().nullable() })
  .strict();
export type AssignConversationRequest = z.infer<typeof assignConversationRequestSchema>;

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

/**
 * Error code of a message that was sent although the text with its file was not (Messenger and
 * Instagram send that text as its own message). It stays on the message through later statuses.
 */
export const CAPTION_NOT_SENT = 'caption_not_sent';

export const threadMessageSchema = z.object({
  id: z.uuid(),
  direction: z.enum(MESSAGE_DIRECTIONS),
  senderType: z.enum(MESSAGE_SENDER_TYPES),
  /** The member who sent it, for agent messages ("who sent it" is never ambiguous). */
  sender: z.object({ membershipId: z.uuid(), name: z.string() }).nullable(),
  content: normalisedContentSchema,
  /** Delivery state of outbound messages; null for inbound. */
  status: z.enum(MESSAGE_STATUSES).nullable(),
  /** Why a send failed, in plain words (FR-INBOX-12); on a sent message, what did not go with it. */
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

// --- Sending (M1-21; requirements FR-INBOX-13, §12.1) --------------------------------------------

/** WhatsApp's text limit; captions are cut by the channel at 1,024 (§10.5). */
export const MESSAGE_TEXT_MAX = 4096;
export const MESSAGE_CAPTION_MAX = 1024;

/** `Idempotency-Key` header: required on every send (§12.1). */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Use 8 to 100 letters, digits, "-" or "_".');

/** How an uploaded file is sent, by its type. */
export function mediaKindFor(mime: string): 'image' | 'video' | 'audio' | 'document' {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/**
 * `POST /v1/conversations/:id/messages`: text, a file (from `POST /v1/files/upload-url`), or both;
 * or an approved WhatsApp template with its variables, in the order the template lists them (M1-22).
 */
export const sendMessageRequestSchema = z
  .object({
    text: z
      .string()
      .trim()
      .max(MESSAGE_TEXT_MAX)
      .optional()
      .transform((v) => (v ? v : undefined)),
    fileId: z.uuid().optional(),
    template: z
      .object({
        id: z.uuid(),
        variables: z.array(templateVariableSchema).max(20).default([]),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => v.text !== undefined || v.fileId !== undefined || v.template !== undefined, {
    message: 'Write a message or attach a file.',
    path: ['text'],
  })
  .refine((v) => !v.template || (v.text === undefined && v.fileId === undefined), {
    message: 'A template is sent on its own, without text or a file.',
    path: ['template'],
  })
  .refine((v) => !v.fileId || !v.text || v.text.length <= MESSAGE_CAPTION_MAX, {
    message: `A caption can be up to ${MESSAGE_CAPTION_MAX} characters.`,
    path: ['text'],
  });
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const messageParamsSchema = z.object({ id: z.uuid(), messageId: z.uuid() }).strict();

// Notes and mentions (M1-21 slice 3; FR-INBOX-16). ----------------------------------------------

export const NOTE_BODY_MAX = 4000;
export const NOTE_MENTIONS_MAX = 20;

/** `POST /v1/conversations/:id/notes`. `mentions` are membership ids of teammates to notify. */
export const createNoteRequestSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Write the note first.')
      .max(NOTE_BODY_MAX, `Shorten the note to ${NOTE_BODY_MAX} characters.`),
    mentions: z
      .array(z.uuid())
      .max(NOTE_MENTIONS_MAX, `Mention at most ${NOTE_MENTIONS_MAX} teammates.`)
      .default([])
      .transform((ids) => [...new Set(ids)]),
  })
  .strict()
  .openapi('CreateNoteRequest');
export type CreateNoteRequest = z.infer<typeof createNoteRequestSchema>;

const notePersonSchema = z.object({ membershipId: z.uuid(), name: z.string() });

/** A private note in the thread. Never sent to the customer. */
export const noteSchema = z
  .object({
    id: z.uuid(),
    conversationId: z.uuid(),
    author: notePersonSchema,
    body: z.string(),
    mentions: z.array(notePersonSchema),
    createdAt: z.iso.datetime(),
  })
  .openapi('Note');
export type Note = z.infer<typeof noteSchema>;

export const noteListResponseSchema = z.object({ data: z.array(noteSchema) }).openapi('NoteList');
export type NoteListResponse = z.infer<typeof noteListResponseSchema>;
