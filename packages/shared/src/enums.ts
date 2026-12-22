// Enum values stored as text + CHECK constraint in Postgres (requirements §11.1).
// The database schema, Zod schemas and UI all read them from here.

/** Tenant lifecycle (requirements §5.3). */
export const TENANT_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'expired',
  'suspended',
  'cancelled',
  'pending_deletion',
  'deleted',
] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** Workspace roles (requirements §6.1; MVP 1 uses owner, admin, agent). */
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'manager', 'agent', 'viewer'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export const MEMBERSHIP_STATUSES = ['active', 'disabled'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const AVAILABILITY_STATUSES = ['online', 'away', 'offline'] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

/** Conversations (requirements §11.3; M1-18). */
export const CONVERSATION_STATUSES = ['open', 'pending', 'snoozed', 'resolved'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

/** Who answers (MVP 2 shows the selector; MVP 1 is always `human`). */
export const CONVERSATION_MODES = ['ai', 'assist', 'human'] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];

export const CONVERSATION_SOURCES = ['dm', 'comment', 'ad', 'broadcast_reply'] as const;
export type ConversationSource = (typeof CONVERSATION_SOURCES)[number];

export const MESSAGE_DIRECTIONS = ['in', 'out'] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

/** `outside`: sent by the Page from Meta's own inbox, shown as "Sent outside Orbit" (M1-25). */
export const MESSAGE_SENDER_TYPES = [
  'contact',
  'agent',
  'system',
  'ai',
  'automation',
  'outside',
] as const;
export type MessageSenderType = (typeof MESSAGE_SENDER_TYPES)[number];

/** Delivery state of a message; inbound messages have none. Moves only forward (M1-18). */
export const MESSAGE_STATUSES = ['queued', 'sent', 'delivered', 'read', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const ATTACHMENT_STATUSES = ['pending', 'ready', 'failed'] as const;
export type AttachmentStatus = (typeof ATTACHMENT_STATUSES)[number];
