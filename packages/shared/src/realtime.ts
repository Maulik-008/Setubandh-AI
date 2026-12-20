import { MESSAGE_STATUSES } from './enums';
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
  type: z.enum(['mention']),
  conversationId: z.uuid(),
});
export type NotificationCreatedEvent = z.infer<typeof notificationCreatedEventSchema>;

export interface ServerToClientEvents {
  'note.created': (event: NoteCreatedEvent) => void;
  'notification.created': (event: NotificationCreatedEvent) => void;
  'message.created': (event: MessageCreatedEvent) => void;
  'conversation.updated': (event: ConversationUpdatedEvent) => void;
  'message.status': (event: MessageStatusEvent) => void;
}

export interface ClientToServerEvents {
  'workspace:join': (body: WorkspaceJoin, ack: (result: RealtimeAck) => void) => void;
  'conversation.open': (body: ConversationRoom, ack: (result: RealtimeAck) => void) => void;
  'conversation.close': (body: ConversationRoom, ack: (result: RealtimeAck) => void) => void;
}
