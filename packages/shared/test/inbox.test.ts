import { describe, expect, it } from 'vitest';
import {
  MESSAGE_PREVIEW_MAX,
  conversationListQuerySchema,
  countsAsUnread,
  isMediaContent,
  messagePreview,
  normalisedContentSchema,
  nextMessageStatus,
  type MessageStatus,
  type NormalisedContent,
} from '../src';

const media = { id: '1', mime: 'image/jpeg', sha256: null };

describe('messagePreview (M1-18)', () => {
  it.each<[NormalisedContent, string]>([
    [{ type: 'text', text: 'Is the blue kurta in stock?' }, 'Is the blue kurta in stock?'],
    [{ type: 'image', media, caption: null }, 'Photo'],
    [{ type: 'image', media, caption: 'This one' }, 'This one'],
    [{ type: 'video', media, caption: null }, 'Video'],
    [{ type: 'audio', media, voice: true }, 'Voice message'],
    [{ type: 'audio', media, voice: false }, 'Audio'],
    [{ type: 'document', media, caption: null, filename: 'invoice.pdf' }, 'Document: invoice.pdf'],
    [{ type: 'sticker', media, animated: false }, 'Sticker'],
    [
      { type: 'location', latitude: 1, longitude: 2, name: 'Shop', address: null },
      'Location: Shop',
    ],
    [{ type: 'location', latitude: 1, longitude: 2, name: null, address: null }, 'Location'],
    [{ type: 'contacts', contacts: [{ name: 'Asha', phones: [] }] }, 'Contact: Asha'],
    [{ type: 'reaction', emoji: '👍', reactedToExternalId: 'w' }, 'Reacted 👍'],
    [{ type: 'reaction', emoji: null, reactedToExternalId: 'w' }, 'Removed a reaction'],
    [
      { type: 'interactive_reply', kind: 'button', replyId: 'y', title: 'Yes', description: null },
      'Yes',
    ],
    [{ type: 'button', text: 'Track order', payload: null }, 'Track order'],
    [
      { type: 'unsupported', originalType: 'order', channel: 'whatsapp' },
      'Message type not supported, open WhatsApp',
    ],
    [
      { type: 'unsupported', originalType: 'location', channel: 'messenger' },
      'Message type not supported, open Messenger',
    ],
    [
      { type: 'story_reply', text: 'Is this in red?', storyUrl: null, storyId: null },
      'Is this in red?',
    ],
    [{ type: 'story_reply', text: '', storyUrl: null, storyId: null }, 'Replied to your story'],
    [{ type: 'story_mention', storyUrl: null }, 'Mentioned you in their story'],
    [{ type: 'shared_post', url: null, title: 'Summer sale' }, 'Shared: Summer sale'],
    [{ type: 'shared_post', url: null, title: null }, 'Shared a post'],
  ])('%j → %s', (content, expected) => {
    expect(messagePreview(content)).toBe(expected);
  });

  it('keeps one line and at most 120 characters, without cutting an emoji', () => {
    expect(messagePreview({ type: 'text', text: 'Hello\n\n  there' })).toBe('Hello there');
    const long = messagePreview({ type: 'text', text: '😀'.repeat(200) });
    expect(Array.from(long)).toHaveLength(MESSAGE_PREVIEW_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/\uFFFD/);
  });

  it('counts everything but reactions as unread, and knows media types', () => {
    expect(countsAsUnread({ type: 'text', text: 'hi' })).toBe(true);
    expect(countsAsUnread({ type: 'reaction', emoji: '👍', reactedToExternalId: 'w' })).toBe(false);
    expect(isMediaContent({ type: 'audio', media, voice: true })).toBe(true);
    expect(isMediaContent({ type: 'text', text: 'hi' })).toBe(false);
  });
});

describe('nextMessageStatus (M1-18)', () => {
  const order: MessageStatus[] = ['queued', 'sent', 'delivered', 'read'];

  it('only moves forward through queued → sent → delivered → read', () => {
    for (const [i, current] of order.entries()) {
      for (const [j, incoming] of order.entries()) {
        expect(nextMessageStatus(current, incoming), `${current} → ${incoming}`).toBe(
          j > i ? incoming : null,
        );
      }
    }
    expect(nextMessageStatus(null, 'delivered')).toBe('delivered');
  });

  it('records failed from any state before read, and nothing leaves failed', () => {
    for (const current of [null, 'queued', 'sent', 'delivered'] as const)
      expect(nextMessageStatus(current, 'failed')).toBe('failed');
    expect(nextMessageStatus('read', 'failed')).toBeNull();
    for (const incoming of [...order, 'failed'] as const)
      expect(nextMessageStatus('failed', incoming)).toBeNull();
  });
});

describe('conversationListQuerySchema (M1-20)', () => {
  it('defaults to the All view, 50 rows, no search', () => {
    expect(conversationListQuerySchema.parse({})).toEqual({ view: 'all', limit: 50 });
  });

  it('trims the search and drops an empty one; coerces the limit from the query string', () => {
    expect(conversationListQuerySchema.parse({ q: '  kurta ', limit: '20' })).toMatchObject({
      q: 'kurta',
      limit: 20,
    });
    expect(conversationListQuerySchema.parse({ q: '   ' }).q).toBeUndefined();
  });

  it('rejects unknown views, oversized pages and searches, and unknown fields', () => {
    for (const input of [
      { view: 'snoozed' },
      { limit: '101' },
      { q: 'x'.repeat(101) },
      { channelId: 'nope' },
      { sort: 'oldest' },
    ])
      expect(conversationListQuerySchema.safeParse(input).success, JSON.stringify(input)).toBe(
        false,
      );
  });
});

describe('unsupported content stored before M1-25', () => {
  it('reads as WhatsApp when it has no channel', () => {
    expect(normalisedContentSchema.parse({ type: 'unsupported', originalType: 'poll' })).toEqual({
      type: 'unsupported',
      originalType: 'poll',
      channel: 'whatsapp',
    });
  });
});
