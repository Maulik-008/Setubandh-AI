import { createHash } from 'node:crypto';

// Messenger and Instagram webhook bodies (M1-25), shaped like Meta's documented examples (the same
// shape as packages/testing/fixtures/meta/{messenger,instagram}). The sandbox signs and posts them.

export type MessagingChannel = 'messenger' | 'instagram';

export interface MessagingEnvelope {
  object: 'page' | 'instagram';
  entry: { id: string; time: number; messaging: Record<string, unknown>[] }[];
}

/**
 * The id a customer has on one Page or Instagram account. Meta scopes these ids (PSID, IGSID) to
 * the business, so the same sandbox customer has a different id on each account. Derived, not
 * stored: the same customer and account always give the same id.
 */
export function scopedId(assetId: string, waId: string): string {
  const digest = createHash('sha256').update(`${assetId}:${waId}`).digest();
  const digits = Array.from(digest.subarray(0, 15), (b) => String(b % 10)).join('');
  return `${(digest[15]! % 9) + 1}${digits}`;
}

/** A Messenger mid (`m_…`) or an Instagram one; both are opaque to the app. */
export function messagingMessageId(channel: MessagingChannel, random: string): string {
  return channel === 'messenger' ? `m_sandbox${random}` : `ig_sandbox${random}`;
}

function envelope(
  channel: MessagingChannel,
  assetId: string,
  item: Record<string, unknown>,
): MessagingEnvelope {
  return {
    object: channel === 'messenger' ? 'page' : 'instagram',
    entry: [{ id: assetId, time: Date.now(), messaging: [item] }],
  };
}

/** The customer sends something to the business. `body` is `message` or `reaction`. */
export function customerEventPayload(input: {
  channel: MessagingChannel;
  assetId: string;
  customerId: string;
  at: number;
  body: Record<string, unknown>;
}): MessagingEnvelope {
  return envelope(input.channel, input.assetId, {
    sender: { id: input.customerId },
    recipient: { id: input.assetId },
    timestamp: input.at,
    ...input.body,
  });
}

/**
 * Meta's echo of a message the business sent. `appId` is the app that sent it; a person typing in
 * Meta's own inbox has none.
 */
export function echoPayload(input: {
  channel: MessagingChannel;
  assetId: string;
  customerId: string;
  id: string;
  at: number;
  appId: string | null;
  message: Record<string, unknown>;
}): MessagingEnvelope {
  return envelope(input.channel, input.assetId, {
    sender: { id: input.assetId },
    recipient: { id: input.customerId },
    timestamp: input.at,
    message: {
      mid: input.id,
      is_echo: true,
      ...(input.appId ? { app_id: Number(input.appId) || input.appId } : {}),
      ...input.message,
    },
  });
}

/** Messenger reports delivery of business messages; Instagram does not. */
export function deliveryPayload(input: {
  assetId: string;
  customerId: string;
  ids: string[];
  at: number;
}): MessagingEnvelope {
  return envelope('messenger', input.assetId, {
    sender: { id: input.customerId },
    recipient: { id: input.assetId },
    timestamp: input.at,
    delivery: { mids: input.ids, watermark: input.at },
  });
}

/** The customer read the chat: Messenger sends a watermark, Instagram the id of the last message. */
export function readPayload(input: {
  channel: MessagingChannel;
  assetId: string;
  customerId: string;
  lastId: string;
  at: number;
}): MessagingEnvelope {
  return envelope(input.channel, input.assetId, {
    sender: { id: input.customerId },
    recipient: { id: input.assetId },
    timestamp: input.at,
    read: input.channel === 'messenger' ? { watermark: input.at } : { mid: input.lastId },
  });
}
