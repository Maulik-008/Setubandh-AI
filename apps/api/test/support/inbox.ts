import { adminQuery } from '@setubandh/testing';
import { uuidv7 } from 'uuidv7';

export interface SeededAttachment {
  channelId: string;
  contactId: string;
  conversationId: string;
  messageId: string;
  attachmentId: string;
  storageKey: string;
}

/**
 * One WhatsApp channel, contact, conversation, inbound image message and its attachment for a
 * workspace, inserted as admin (the worker writes these in production, M1-18).
 */
export async function seedAttachment(
  adminUrl: string,
  tenantId: string,
  options: {
    status?: 'pending' | 'ready' | 'failed';
    mime?: string;
    assigneeMembershipId?: string | null;
  } = {},
): Promise<SeededAttachment> {
  const channelId = uuidv7();
  const contactId = uuidv7();
  const conversationId = uuidv7();
  const messageId = uuidv7();
  const attachmentId = uuidv7();
  const createdAt = new Date();
  const status = options.status ?? 'ready';
  const storageKey = `tenants/${tenantId}/attachments/${attachmentId}`;
  await adminQuery(
    adminUrl,
    `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
     VALUES ($1, $2, 'whatsapp', 'Shop', $3, '{"wabaId":"1"}', 'v1.sealed')`,
    [channelId, tenantId, String(Date.now()) + String(Math.floor(Math.random() * 1e6))],
  );
  await adminQuery(
    adminUrl,
    `INSERT INTO contacts (id, tenant_id, name, phone_e164) VALUES ($1, $2, 'Riya', '+919876543210')`,
    [contactId, tenantId],
  );
  await adminQuery(
    adminUrl,
    `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, assignee_membership_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [conversationId, tenantId, channelId, contactId, options.assigneeMembershipId ?? null],
  );
  await adminQuery(
    adminUrl,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
     VALUES ($1, $2, $3, $4, 'in', 'contact', 'image', '{"type":"image","media":{"id":"1","mime":"image/png","sha256":null},"caption":null}', now(), $5)`,
    [messageId, tenantId, conversationId, channelId, createdAt],
  );
  await adminQuery(
    adminUrl,
    `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime, size_bytes, storage_key, status)
     VALUES ($1, $2, $3, $4, $5, 'image', $6, $7, $8, $9)`,
    [
      attachmentId,
      tenantId,
      messageId,
      createdAt,
      channelId,
      options.mime ?? 'image/png',
      status === 'ready' ? 10 : null,
      status === 'ready' ? storageKey : null,
      status,
    ],
  );
  return { channelId, contactId, conversationId, messageId, attachmentId, storageKey };
}

export interface SeedConversationOptions {
  channelId?: string;
  contactName?: string;
  phone?: string | null;
  /** Text of the messages, oldest first; the last one becomes the preview. */
  texts?: string[];
  assigneeMembershipId?: string | null;
  status?: 'open' | 'resolved';
  lastActivityAt?: Date;
  unreadCount?: number;
  /** Defaults to 24 hours after the last message, as the worker sets it (M1-22). */
  windowExpiresAt?: Date | null;
}

/** A WhatsApp channel for a workspace, inserted as admin (M1-16 creates them in production). */
export async function seedChannel(adminUrl: string, tenantId: string, name = 'Shop') {
  const channelId = uuidv7();
  await adminQuery(
    adminUrl,
    `INSERT INTO channels (id, tenant_id, type, name, external_id, external_meta, credentials_enc)
     VALUES ($1, $2, 'whatsapp', $3, $4, '{"wabaId":"1"}', 'v1.sealed')`,
    [channelId, tenantId, name, String(Date.now()) + String(Math.floor(Math.random() * 1e6))],
  );
  return channelId;
}

/** A contact, a conversation and its text messages, as the worker stores them (M1-18). */
export async function seedConversation(
  adminUrl: string,
  tenantId: string,
  options: SeedConversationOptions = {},
): Promise<{ channelId: string; contactId: string; conversationId: string }> {
  const channelId = options.channelId ?? (await seedChannel(adminUrl, tenantId));
  const contactId = uuidv7();
  const conversationId = uuidv7();
  const texts = options.texts ?? ['Hello'];
  const at = options.lastActivityAt ?? new Date();
  await adminQuery(
    adminUrl,
    `INSERT INTO contacts (id, tenant_id, name, phone_e164) VALUES ($1, $2, $3, $4)`,
    [contactId, tenantId, options.contactName ?? 'Riya', options.phone ?? null],
  );
  await adminQuery(
    adminUrl,
    `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, assignee_membership_id, status,
       last_activity_at, last_inbound_at, last_message_preview, unread_count, resolved_at,
       window_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, CASE WHEN $6 = 'resolved' THEN $7::timestamptz END,
       $10)`,
    [
      conversationId,
      tenantId,
      channelId,
      contactId,
      options.assigneeMembershipId ?? null,
      options.status ?? 'open',
      at,
      texts.at(-1) ?? null,
      options.unreadCount ?? texts.length,
      options.windowExpiresAt === undefined
        ? new Date(at.getTime() + 24 * 60 * 60 * 1000)
        : options.windowExpiresAt,
    ],
  );
  for (const [i, text] of texts.entries()) {
    const sentAt = new Date(at.getTime() - (texts.length - 1 - i) * 1000);
    await adminQuery(
      adminUrl,
      `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type, type, content, sent_at, created_at)
       VALUES ($1, $2, $3, $4, 'in', 'contact', 'text', $5, $6, $6)`,
      [
        uuidv7(),
        tenantId,
        conversationId,
        channelId,
        JSON.stringify({ type: 'text', text }),
        sentAt,
      ],
    );
  }
  return { channelId, contactId, conversationId };
}

export interface SeedMessageOptions {
  conversationId: string;
  channelId: string;
  content: Record<string, unknown> & { type: string };
  direction?: 'in' | 'out';
  senderType?: 'contact' | 'agent' | 'system' | 'ai' | 'automation' | 'outside';
  senderMembershipId?: string | null;
  status?: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | null;
  errorCode?: string | null;
  errorText?: string | null;
  sentAt?: Date;
  /** Adds an attachment row for media content. */
  attachment?: { status: 'pending' | 'ready' | 'failed'; mime?: string; filename?: string | null };
}

/** One message (any type) in a conversation, as the worker or the sender stores it. */
export async function seedMessage(
  adminUrl: string,
  tenantId: string,
  options: SeedMessageOptions,
): Promise<{ messageId: string; attachmentId: string | null }> {
  const messageId = uuidv7();
  const sentAt = options.sentAt ?? new Date();
  const direction = options.direction ?? 'in';
  await adminQuery(
    adminUrl,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_id, direction, sender_type,
       sender_membership_id, type, content, status, error_code, error_text, sent_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
    [
      messageId,
      tenantId,
      options.conversationId,
      options.channelId,
      direction,
      options.senderType ?? (direction === 'in' ? 'contact' : 'agent'),
      options.senderMembershipId ?? null,
      options.content.type,
      JSON.stringify(options.content),
      options.status ?? (direction === 'out' ? 'sent' : null),
      options.errorCode ?? null,
      options.errorText ?? null,
      sentAt,
    ],
  );
  if (!options.attachment) return { messageId, attachmentId: null };
  const attachmentId = uuidv7();
  const ready = options.attachment.status === 'ready';
  await adminQuery(
    adminUrl,
    `INSERT INTO attachments (id, tenant_id, message_id, message_created_at, channel_id, kind, mime,
       size_bytes, storage_key, filename, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      attachmentId,
      tenantId,
      messageId,
      sentAt,
      options.channelId,
      options.content.type,
      options.attachment.mime ?? 'image/jpeg',
      ready ? 2048 : null,
      ready ? `tenants/${tenantId}/attachments/${attachmentId}` : null,
      options.attachment.filename ?? null,
      options.attachment.status,
    ],
  );
  return { messageId, attachmentId };
}

/**
 * Parses a message from the shared `app-events` channel. Test files run in parallel on one Valkey,
 * and the realtime suite publishes malformed messages on purpose, so a listener must skip them.
 */
export function parseAppEvent(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
