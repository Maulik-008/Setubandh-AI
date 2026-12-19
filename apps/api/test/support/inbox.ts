import { adminQuery } from '@setubandh/testing';
import { uuidv7 } from 'uuidv7';

export interface SeededAttachment {
  channelId: string;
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
  return { channelId, conversationId, messageId, attachmentId, storageKey };
}
