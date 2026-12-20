import { normalisedEventSchema, type NormalisedEvent } from '@setubandh/shared';
import { metaFixture, metaFixtureNames } from '@setubandh/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseWhatsAppWebhook } from '../src/index';

// M1-17: WhatsApp webhook → normalised events, over every fixture in
// packages/testing/fixtures/meta/whatsapp (Meta's documented examples, later real recordings).

type Expectation = Partial<NormalisedEvent> & Record<string, unknown>;

const media = (id: string, mime: string) => ({
  id,
  mime,
  sha256: 'IN0b8ACD0xL6QVcdr+Ek4ehytD8YEm4k9DdBsU3HT1w=',
});

/** What each fixture must parse to (one event each). */
const EXPECTED: Record<string, Expectation> = {
  'message-text': {
    kind: 'message',
    externalId: 'wamid.text-example',
    from: '16315551181',
    profileName: 'Riya Sharma',
    timestamp: '2025-12-15T12:00:00.000Z',
    replyToExternalId: null,
    phoneNumberId: '106540352242922',
    content: { type: 'text', text: 'Do you have this in size M?' },
  },
  'message-text-reply': {
    kind: 'message',
    replyToExternalId: 'wamid.earlier-business-message',
    content: { type: 'text', text: 'Yes, this one' },
  },
  'message-image': {
    kind: 'message',
    content: { type: 'image', media: media('1003383421387256', 'image/jpeg'), caption: 'this one' },
  },
  'message-video': {
    kind: 'message',
    content: {
      type: 'video',
      media: media('1013620523619432', 'video/mp4'),
      caption: 'how it fits',
    },
  },
  'message-audio': {
    kind: 'message',
    content: { type: 'audio', media: media('1003383421387257', 'audio/mpeg'), voice: false },
  },
  'message-voice': {
    kind: 'message',
    content: {
      type: 'audio',
      media: media('1003383421387258', 'audio/ogg; codecs=opus'),
      voice: true,
    },
  },
  'message-document': {
    kind: 'message',
    content: {
      type: 'document',
      media: media('1003383421387259', 'application/pdf'),
      caption: 'my order',
      filename: 'order-1042.pdf',
    },
  },
  'message-sticker': {
    kind: 'message',
    content: { type: 'sticker', media: media('1003383421387260', 'image/webp'), animated: false },
  },
  'message-sticker-animated': {
    kind: 'message',
    content: { type: 'sticker', media: media('1003383421387261', 'image/webp'), animated: true },
  },
  'message-location': {
    kind: 'message',
    content: {
      type: 'location',
      latitude: 19.0544,
      longitude: 72.8406,
      name: 'Bandra Store',
      address: 'Hill Road, Bandra West, Mumbai',
    },
  },
  'message-contacts': {
    kind: 'message',
    content: { type: 'contacts', contacts: [{ name: 'Arjun Mehta', phones: ['+91 98200 11223'] }] },
  },
  'message-reaction': {
    kind: 'message',
    content: {
      type: 'reaction',
      emoji: '\u{1F44D}',
      reactedToExternalId: 'wamid.earlier-business-message',
    },
  },
  'message-reaction-removed': {
    kind: 'message',
    content: {
      type: 'reaction',
      emoji: null,
      reactedToExternalId: 'wamid.earlier-business-message',
    },
  },
  'message-interactive-button-reply': {
    kind: 'message',
    content: {
      type: 'interactive_reply',
      kind: 'button',
      replyId: 'size_m',
      title: 'Size M',
      description: null,
    },
  },
  'message-interactive-list-reply': {
    kind: 'message',
    content: {
      type: 'interactive_reply',
      kind: 'list',
      replyId: 'cod',
      title: 'Cash on delivery',
      description: 'Pay when it arrives',
    },
  },
  'message-button': {
    kind: 'message',
    replyToExternalId: 'wamid.template-message',
    content: { type: 'button', text: 'Track my order', payload: 'TRACK_ORDER' },
  },
  'message-order': {
    kind: 'message',
    content: { type: 'unsupported', originalType: 'order', channel: 'whatsapp' },
  },
  'message-system': {
    kind: 'message',
    content: { type: 'unsupported', originalType: 'system', channel: 'whatsapp' },
  },
  'message-unsupported': {
    kind: 'message',
    content: { type: 'unsupported', originalType: 'unsupported', channel: 'whatsapp' },
  },
  'status-sent': {
    kind: 'status',
    externalId: 'wamid.outbound-example',
    status: 'sent',
    recipient: '16315551181',
    timestamp: '2025-12-15T12:00:00.000Z',
    error: null,
  },
  'status-delivered': { kind: 'status', status: 'delivered', error: null },
  'status-read': { kind: 'status', status: 'read', error: null },
  'status-failed': {
    kind: 'status',
    status: 'failed',
    error: {
      code: 131047,
      message:
        "More than 24 hours have passed since the customer's last message. Send an approved template instead.",
      channelState: 'unchanged',
      retry: 'no',
    },
  },
  'template-status-update': {
    kind: 'template_status',
    templateId: '594425479261596',
    wabaId: '102290129340398',
    name: 'order_update',
    language: 'en_US',
    status: 'APPROVED',
    reason: null,
  },
  'phone-number-quality-update': {
    kind: 'quality_update',
    displayNumber: '15550783881',
    event: 'FLAGGED',
    currentLimit: 'TIER_1K',
  },
  'account-update': {
    kind: 'account_update',
    event: 'ACCOUNT_RESTRICTION',
    banState: 'SCHEDULE_FOR_DISABLE',
    restrictions: [{ type: 'RESTRICTED_ADD_PHONE_NUMBER_ACTION', expiresAt: '1766400000' }],
  },
};

describe('parseWhatsAppWebhook: fixtures', () => {
  const names = metaFixtureNames('whatsapp');

  it('has an expectation for every fixture, and a fixture for every expectation', () => {
    expect(names).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const name of names) {
    it(`AC: ${name} parses to the expected normalised event`, () => {
      const events = parseWhatsAppWebhook(metaFixture('whatsapp', name));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ channel: 'whatsapp', ...EXPECTED[name] });
      // Every event is valid against the shared contract M1-18 stores.
      expect(normalisedEventSchema.safeParse(events[0]).success).toBe(true);
    });
  }

  it('AC guard: every WhatsApp type in plan §4.4 has a fixture', () => {
    // Plan §4.4 WhatsApp list. "Template echoes" are our own sent templates (rendered from our
    // outbound rows), not an inbound webhook type, so they need no inbound fixture.
    const required: Record<string, (e: NormalisedEvent) => boolean> = {
      text: (e) => e.kind === 'message' && e.content.type === 'text',
      image: (e) => e.kind === 'message' && e.content.type === 'image',
      video: (e) => e.kind === 'message' && e.content.type === 'video',
      audio: (e) => e.kind === 'message' && e.content.type === 'audio' && !e.content.voice,
      'voice note': (e) => e.kind === 'message' && e.content.type === 'audio' && e.content.voice,
      document: (e) => e.kind === 'message' && e.content.type === 'document',
      sticker: (e) => e.kind === 'message' && e.content.type === 'sticker',
      location: (e) => e.kind === 'message' && e.content.type === 'location',
      'contact card': (e) => e.kind === 'message' && e.content.type === 'contacts',
      reaction: (e) => e.kind === 'message' && e.content.type === 'reaction',
      'button reply': (e) =>
        e.kind === 'message' &&
        e.content.type === 'interactive_reply' &&
        e.content.kind === 'button',
      'list reply': (e) =>
        e.kind === 'message' && e.content.type === 'interactive_reply' && e.content.kind === 'list',
      'template quick-reply button': (e) => e.kind === 'message' && e.content.type === 'button',
      unsupported: (e) => e.kind === 'message' && e.content.type === 'unsupported',
      'status sent': (e) => e.kind === 'status' && e.status === 'sent',
      'status delivered': (e) => e.kind === 'status' && e.status === 'delivered',
      'status read': (e) => e.kind === 'status' && e.status === 'read',
      'status failed': (e) => e.kind === 'status' && e.status === 'failed',
    };
    const all = names.flatMap((name) => parseWhatsAppWebhook(metaFixture('whatsapp', name)));
    const missing = Object.entries(required)
      .filter(([, matches]) => !all.some(matches))
      .map(([type]) => type);
    expect(missing, 'add a fixture to packages/testing/fixtures/meta/whatsapp').toEqual([]);
  });
});

describe('parseWhatsAppWebhook: bad data never throws', () => {
  it('turns a non-WhatsApp or malformed envelope into one parse_error', () => {
    for (const payload of [null, 'x', {}, { object: 'page', entry: [] }, { entry: 1 }]) {
      const events = parseWhatsAppWebhook(payload);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ kind: 'parse_error', part: 'envelope' });
    }
  });

  it('keeps parsing the rest of a batch when one message is invalid', () => {
    const payload = metaFixture('whatsapp', 'message-text') as {
      entry: { changes: { value: { messages: unknown[] } }[] }[];
    };
    const value = payload.entry[0]!.changes[0]!.value;
    value.messages = [{ from: '1' }, ...value.messages, { id: 'x', type: 'text' }];
    const events = parseWhatsAppWebhook(payload);
    expect(events.map((e) => (e.kind === 'parse_error' ? `error:${e.part}` : e.kind))).toEqual([
      'error:message',
      'message',
      'error:message',
    ]);
  });

  it('ignores fields it does not use, and parse errors carry no customer text', () => {
    expect(
      parseWhatsAppWebhook({
        object: 'whatsapp_business_account',
        entry: [{ id: '1', changes: [{ field: 'security', value: { event: 'PIN_CHANGED' } }] }],
      }),
    ).toEqual([]);
    const events = parseWhatsAppWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '1',
          changes: [
            {
              field: 'messages',
              value: {
                messages: [{ from: 'secret-number', id: 'm', timestamp: 'later', type: 'text' }],
              },
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(events)).not.toContain('secret-number');
  });

  // Property tests (M1-17 spec): random batches never throw, and the event count equals the
  // number of messages plus statuses (an invalid one becomes a parse_error, never vanishes).
  const validMessage = fc.record({
    from: fc.stringMatching(/^\d{6,15}$/),
    id: fc.string({ minLength: 1 }).map((s) => `wamid.${s}`),
    timestamp: fc.integer({ min: 0, max: 4_000_000_000 }).map(String),
    type: fc.constantFrom('text', 'image', 'reaction', 'location', 'order', 'brand_new_type'),
    text: fc.record({ body: fc.string() }),
    image: fc.record({ id: fc.string({ minLength: 1 }), mime_type: fc.string() }),
    reaction: fc.record({ message_id: fc.string({ minLength: 1 }), emoji: fc.string() }),
    location: fc.record({
      latitude: fc.double({ noNaN: true }),
      longitude: fc.double({ noNaN: true }),
    }),
  });
  const validStatus = fc.record({
    id: fc.string({ minLength: 1 }),
    status: fc.constantFrom('sent', 'delivered', 'read', 'failed'),
    timestamp: fc.integer({ min: 0, max: 4_000_000_000 }).map(String),
    recipient_id: fc.string({ minLength: 1 }),
    errors: fc.option(fc.array(fc.record({ code: fc.integer() }), { maxLength: 2 }), {
      nil: undefined,
    }),
  });
  const anyItem = (valid: fc.Arbitrary<object>) => fc.oneof(valid, fc.anything());

  it('random batches never throw; events = messages + statuses', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            messages: fc.array(anyItem(validMessage), { maxLength: 5 }),
            statuses: fc.array(anyItem(validStatus), { maxLength: 5 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        (changes) => {
          const payload = {
            object: 'whatsapp_business_account',
            entry: [
              {
                id: '1',
                changes: changes.map((value) => ({
                  field: 'messages',
                  value: { metadata: { phone_number_id: '1' }, ...value },
                })),
              },
            ],
          };
          const events = parseWhatsAppWebhook(payload);
          const expected = changes.reduce((n, c) => n + c.messages.length + c.statuses.length, 0);
          expect(events).toHaveLength(expected);
          for (const event of events)
            expect(normalisedEventSchema.safeParse(event).success).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('any JSON at all never throws', () => {
    fc.assert(
      fc.property(fc.anything(), (payload) => {
        expect(Array.isArray(parseWhatsAppWebhook(payload))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});
