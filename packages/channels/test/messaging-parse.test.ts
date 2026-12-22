import { messagingEventSchema, type MessagingEvent } from '@setubandh/shared';
import { metaFixture, metaFixtureNames } from '@setubandh/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseInstagramWebhook, parseMessengerWebhook } from '../src/index';

// M1-25: Messenger and Instagram webhooks → normalised events, over every fixture in
// packages/testing/fixtures/meta/{messenger,instagram} (Meta's documented shapes, later real
// recordings).

type Expectation = Record<string, unknown>;

const PAGE = '106540352242901';
const PSID = '6781234567890123';
const IG = '17841400000000001';
const IGSID = '5432109876543210';
const TIME = '2025-12-15T12:00:00.000Z';
const cdn = (name: string) =>
  `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${name}&signature=abc`;
const media = (name: string) => ({ id: cdn(name), mime: null, sha256: null });

const fromCustomer = (externalId: string, content: Expectation, extra: Expectation = {}) => ({
  kind: 'message',
  externalId,
  timestamp: TIME,
  replyToExternalId: null,
  content,
  ...extra,
});

const MESSENGER: Record<string, Expectation> = {
  'message-text': fromCustomer('m_text-example', {
    type: 'text',
    text: 'Do you have this kurta in blue?',
  }),
  'message-text-reply': fromCustomer(
    'm_reply-example',
    { type: 'text', text: 'Yes, that one' },
    { replyToExternalId: 'm_earlier-page-message' },
  ),
  'message-image': fromCustomer('m_image-example', {
    type: 'image',
    media: media('image'),
    caption: null,
  }),
  'message-video': fromCustomer('m_video-example', {
    type: 'video',
    media: media('video'),
    caption: null,
  }),
  'message-audio': fromCustomer('m_audio-example', {
    type: 'audio',
    media: media('audio'),
    voice: false,
  }),
  'message-file': fromCustomer('m_file-example', {
    type: 'document',
    media: media('file'),
    caption: null,
    filename: null,
  }),
  'message-sticker': fromCustomer('m_sticker-example', {
    type: 'sticker',
    media: media('sticker'),
    animated: false,
  }),
  'message-quick-reply': fromCustomer('m_quick-example', {
    type: 'button',
    text: 'Track my order',
    payload: 'TRACK_ORDER',
  }),
  'message-fallback': fromCustomer('m_fallback-example', {
    type: 'shared_post',
    url: 'https://example.com/sale',
    title: 'Summer sale',
  }),
  'message-location': fromCustomer('m_location-example', {
    type: 'unsupported',
    originalType: 'location',
    channel: 'messenger',
  }),
  postback: fromCustomer('m_postback-example', {
    type: 'button',
    text: 'Get started',
    payload: 'GET_STARTED',
  }),
  reaction: fromCustomer(`reaction:m_earlier-page-message:${PSID}:1765800000000`, {
    type: 'reaction',
    emoji: '❤',
    reactedToExternalId: 'm_earlier-page-message',
  }),
  'reaction-removed': fromCustomer(`reaction:m_earlier-page-message:${PSID}:1765800000000`, {
    type: 'reaction',
    emoji: null,
    reactedToExternalId: 'm_earlier-page-message',
  }),
  'echo-outside': {
    kind: 'echo',
    externalId: 'm_echo-outside-example',
    to: PSID,
    appId: null,
    content: { type: 'text', text: 'Typed in Business Suite' },
  },
  'echo-app': {
    kind: 'echo',
    externalId: 'm_echo-app-example',
    to: PSID,
    appId: '1234567890',
  },
  delivery: {
    kind: 'delivery',
    customer: PSID,
    externalIds: ['m_earlier-page-message'],
    watermark: TIME,
  },
  read: { kind: 'read', customer: PSID, externalId: null, watermark: TIME },
};

const INSTAGRAM: Record<string, Expectation> = {
  'message-text': fromCustomer('ig_text-example', {
    type: 'text',
    text: 'Is this available in M?',
  }),
  'message-image': fromCustomer('ig_image-example', {
    type: 'image',
    media: media('image'),
    caption: null,
  }),
  'message-video': fromCustomer('ig_video-example', {
    type: 'video',
    media: media('video'),
    caption: null,
  }),
  'message-audio': fromCustomer('ig_audio-example', {
    type: 'audio',
    media: media('audio'),
    voice: false,
  }),
  'story-reply': fromCustomer('ig_story-reply-example', {
    type: 'story_reply',
    text: 'Is this in red?',
    storyUrl: cdn('story'),
    storyId: '17920000000000001',
  }),
  'story-mention': fromCustomer('ig_story-mention-example', {
    type: 'story_mention',
    storyUrl: cdn('mention'),
  }),
  'message-share': fromCustomer('ig_share-example', {
    type: 'shared_post',
    url: cdn('share'),
    title: null,
  }),
  'message-reel': fromCustomer('ig_reel-example', {
    type: 'shared_post',
    url: cdn('reel'),
    title: 'New arrivals',
  }),
  'message-unsupported': fromCustomer('ig_unsupported-example', {
    type: 'unsupported',
    originalType: 'unsupported',
    channel: 'instagram',
  }),
  postback: fromCustomer('ig_postback-example', {
    type: 'button',
    text: 'Opening hours',
    payload: 'HOURS',
  }),
  reaction: fromCustomer(`reaction:ig_earlier-business-message:${IGSID}:1765800000000`, {
    type: 'reaction',
    emoji: '❤️',
    reactedToExternalId: 'ig_earlier-business-message',
  }),
  'echo-outside': {
    kind: 'echo',
    externalId: 'ig_echo-outside-example',
    to: IGSID,
    appId: null,
    content: { type: 'text', text: 'Replied from the Instagram app' },
  },
  read: {
    kind: 'read',
    customer: IGSID,
    externalId: 'ig_earlier-business-message',
    watermark: null,
  },
};

const CASES = [
  { channel: 'messenger', parse: parseMessengerWebhook, expected: MESSENGER, assetId: PAGE },
  { channel: 'instagram', parse: parseInstagramWebhook, expected: INSTAGRAM, assetId: IG },
] as const;

for (const { channel, parse, expected, assetId } of CASES) {
  describe(`${channel} webhook: fixtures`, () => {
    const names = metaFixtureNames(channel);

    it('has an expectation for every fixture, and a fixture for every expectation', () => {
      expect(names).toEqual(Object.keys(expected).sort());
    });

    for (const name of names) {
      it(`AC: ${name} parses to the expected normalised event`, () => {
        const events = parse(metaFixture(channel, name));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ channel, assetId, ...expected[name] });
        expect(messagingEventSchema.safeParse(events[0]).success).toBe(true);
      });
    }

    it('names the customer as the sender of every customer message', () => {
      const customer = channel === 'messenger' ? PSID : IGSID;
      for (const name of names) {
        for (const e of parse(metaFixture(channel, name))) {
          if (e.kind === 'message') expect(e.from).toBe(customer);
        }
      }
    });
  });
}

describe('AC guard: every type in plan §4.4 has a fixture', () => {
  const all = (channel: 'messenger' | 'instagram') => {
    const parse = channel === 'messenger' ? parseMessengerWebhook : parseInstagramWebhook;
    return metaFixtureNames(channel).flatMap((n) => parse(metaFixture(channel, n)));
  };
  const has = (events: MessagingEvent[], test: (e: MessagingEvent) => boolean) => events.some(test);
  const content =
    (type: string) =>
    (e: MessagingEvent): boolean =>
      e.kind === 'message' && e.content.type === type;

  it('Messenger: text, image, video, audio, file, quick reply, postback, reaction, echo, delivery, read', () => {
    const events = all('messenger');
    for (const type of ['text', 'image', 'video', 'audio', 'document', 'button', 'reaction']) {
      expect(has(events, content(type)), type).toBe(true);
    }
    expect(has(events, (e) => e.kind === 'echo' && e.appId === null)).toBe(true);
    expect(has(events, (e) => e.kind === 'delivery')).toBe(true);
    expect(has(events, (e) => e.kind === 'read')).toBe(true);
  });

  it('Instagram: text, image, video, audio, story reply, story mention, reaction, shared post, echo', () => {
    const events = all('instagram');
    for (const type of [
      'text',
      'image',
      'video',
      'audio',
      'story_reply',
      'story_mention',
      'reaction',
      'shared_post',
    ]) {
      expect(has(events, content(type)), type).toBe(true);
    }
    expect(has(events, (e) => e.kind === 'echo')).toBe(true);
  });
});

describe('messaging webhook: bad and unusual input', () => {
  const item = (extra: Record<string, unknown>) => ({
    sender: { id: PSID },
    recipient: { id: PAGE },
    timestamp: 1765800000000,
    ...extra,
  });
  const page = (messaging: unknown[]) => ({ object: 'page', entry: [{ id: PAGE, messaging }] });

  it('turns a malformed item into a parse_error and still parses the rest', () => {
    const events = parseMessengerWebhook(
      page([{ sender: {} }, item({ message: { mid: 'm_ok', text: 'hi' } })]),
    );
    expect(events.map((e) => e.kind)).toEqual(['parse_error', 'message']);
    expect(events[0]).toMatchObject({ part: 'messaging', assetId: PAGE });
  });

  it('refuses another object, and never puts customer text in a reason', () => {
    expect(parseMessengerWebhook({ object: 'instagram', entry: [] })).toEqual([
      expect.objectContaining({ kind: 'parse_error', part: 'envelope' }),
    ]);
    const [e] = parseMessengerWebhook(page([item({ message: { mid: 5, text: 'secret words' } })]));
    expect(e?.kind === 'parse_error' && e.reason).not.toContain('secret');
  });

  it('skips a message the customer deleted, and names unhandled items by their keys only', () => {
    expect(
      parseInstagramWebhook({
        object: 'instagram',
        entry: [{ id: IG, messaging: [item({ message: { mid: 'x', is_deleted: true } })] }],
      }),
    ).toEqual([]);
    expect(parseMessengerWebhook(page([item({ optin: { ref: 'promo' } })]))).toEqual([
      expect.objectContaining({ kind: 'parse_error', reason: 'unhandled optin' }),
    ]);
  });

  it('stores each attachment of one message under its own id', () => {
    const events = parseMessengerWebhook(
      page([
        item({
          message: {
            mid: 'm_two',
            attachments: [
              { type: 'image', payload: { url: 'https://cdn.example/a' } },
              { type: 'image', payload: { url: 'https://cdn.example/b' } },
            ],
          },
        }),
      ]),
    );
    expect(events.map((e) => e.kind === 'message' && e.externalId)).toEqual(['m_two', 'm_two#1']);
  });

  it('a media attachment without a URL is unsupported, not a crash', () => {
    const [e] = parseMessengerWebhook(
      page([
        item({ message: { mid: 'm_nourl', attachments: [{ type: 'video', payload: null }] } }),
      ]),
    );
    expect(e).toMatchObject({ content: { type: 'unsupported', originalType: 'video' } });
  });

  it('never throws, and every event matches the shared contract (property)', () => {
    fc.assert(
      fc.property(fc.anything(), fc.constantFrom('page', 'instagram'), (messaging, object) => {
        const payload = { object, entry: [{ id: PAGE, messaging: [messaging] }] };
        const events = [...parseMessengerWebhook(payload), ...parseInstagramWebhook(payload)];
        for (const e of events) expect(messagingEventSchema.safeParse(e).success).toBe(true);
      }),
    );
  });
});
