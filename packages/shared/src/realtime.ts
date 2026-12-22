import { CHANNEL_STATUSES } from './channels';
import { MESSAGE_STATUSES } from './enums';
import { NOTIFICATION_TYPES } from './notifications';
import { z } from './zod';

// Realtime over Socket.IO (M1-19; requirements §12.4). Delivery is best effort: clients refetch
// with TanStack Query on reconnect. Payloads carry ids, never message text (rule 7): the client
// fetches what it shows through the API, which checks permissions again.

export const REALTIME_NAMESPACE = '/rt';

/** Client → server: choose the workspace this connection follows (membership checked). */
export const workspaceJoinSchema = z.object({ workspaceId: z.uuid() }).strict();
export type WorkspaceJoin = z.infer<typeof workspaceJoinSchema>;

/** Client → server: a thread is open / closed (joins or leaves its conversation room). */
export const conversationRoomSchema = z.object({ conversationId: z.uuid() }).strict();
export type ConversationRoom = z.infer<typeof conversationRoomSchema>;

/** Every acknowledgement: ok, or the API error code that refused it. */
export type RealtimeAck = { ok: true } | { ok: false; code: string };

export const messageCreatedEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
});
export type MessageCreatedEvent = z.infer<typeof messageCreatedEventSchema>;

export const conversationUpdatedEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
});
export type ConversationUpdatedEvent = z.infer<typeof conversationUpdatedEventSchema>;

/** An outbound message's delivery state moved (§12.4); the client refetches the thread. */
export const messageStatusEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
  status: z.enum(MESSAGE_STATUSES),
});
export type MessageStatusEvent = z.infer<typeof messageStatusEventSchema>;

/** A private note was added to a conversation (M1-21); the client refetches its notes. */
export const noteCreatedEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  noteId: z.uuid(),
});
export type NoteCreatedEvent = z.infer<typeof noteCreatedEventSchema>;

/** Sent only to the member it is for (M1-21 mentions; the notification centre is M1-29). */
export const notificationCreatedEventSchema = z.object({
  workspaceId: z.uuid(),
  notificationId: z.uuid(),
  type: z.enum(NOTIFICATION_TYPES),
  /** Null for a channel notification (M1-26). */
  conversationId: z.uuid().nullable(),
});

/** A channel's health changed (M1-26); sent to every member of the workspace. */
export const channelHealthEventSchema = z.object({
  workspaceId: z.uuid(),
  channelId: z.uuid(),
  status: z.enum(CHANNEL_STATUSES),
});
export type ChannelHealthEvent = z.infer<typeof channelHealthEventSchema>;
export type NotificationCreatedEvent = z.infer<typeof notificationCreatedEventSchema>;

// --- Presence (M1-23; FR-INBOX-19). Ephemeral: never stored, never logged. -------------------

/** Who has a thread open, one entry per member (two tabs count once). Sent to the room. */
export const presenceViewersEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  viewers: z.array(z.object({ membershipId: z.uuid(), name: z.string() })),
});
export type PresenceViewersEvent = z.infer<typeof presenceViewersEventSchema>;

/** A teammate is typing in the thread (reply or note). Clients show it for PRESENCE_TYPING_TTL_MS. */
export const presenceTypingEventSchema = z.object({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  membershipId: z.uuid(),
  name: z.string(),
});
export type PresenceTypingEvent = z.infer<typeof presenceTypingEventSchema>;

/** The client signals typing at most this often... */
export const PRESENCE_TYPING_THROTTLE_MS = 3000;
/** ...and the line clears this long after the last signal. */
export const PRESENCE_TYPING_TTL_MS = 6000;

export interface ServerToClientEvents {
  'presence.viewers': (event: PresenceViewersEvent) => void;
  'presence.typing': (event: PresenceTypingEvent) => void;
  'note.created': (event: NoteCreatedEvent) => void;
  'notification.created': (event: NotificationCreatedEvent) => void;
  'message.created': (event: MessageCreatedEvent) => void;
  'conversation.updated': (event: ConversationUpdatedEvent) => void;
  'message.status': (event: MessageStatusEvent) => void;
  'channel.health': (event: ChannelHealthEvent) => void;
}

export interface ClientToServerEvents {
  'workspace:join': (body: WorkspaceJoin, ack: (result: RealtimeAck) => void) => void;
  'conversation.open': (body: ConversationRoom, ack: (result: RealtimeAck) => void) => void;
  'conversation.close': (body: ConversationRoom, ack: (result: RealtimeAck) => void) => void;
  /** No acknowledgement: typing signals are fire and forget. */
  'conversation.typing': (body: ConversationRoom) => void;
}
