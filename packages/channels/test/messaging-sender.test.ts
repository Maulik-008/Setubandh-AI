import { graphError, startFakeGraph, type FakeGraph } from '@setubandh/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ChannelSendError,
  downloadMetaCdnMedia,
  GraphClient,
  mapMessagingErrorCode,
  MediaTooLargeError,
  MetaApiError,
  MetaMessagingSender,
} from '../src/index';

// M1-25: Messenger and Instagram sends over the Graph client, against a fake Graph API server.
const PAGE = '106540352242901';
const TOKEN = 'EAAG-page-token';
const PSID = '6781234567890123';

describe('MetaMessagingSender (requirements §10.5)', () => {
  let graph: FakeGraph;
  const sender = (channel: 'messenger' | 'instagram') =>
    new MetaMessagingSender(new GraphClient({ baseUrl: graph.url, version: 'v24.0' }), {
      channel,
      pageId: PAGE,
      accessToken: TOKEN,
    });

  beforeAll(async () => {
    graph = await startFakeGraph();
  });
  afterAll(() => graph.close());
  beforeEach(() => {
    graph.reset();
    graph.on('POST', `${PAGE}/messages`, () => ({
      body: { recipient_id: PSID, message_id: `m_sent-${graph.calls.length}` },
    }));
    graph.on('POST', `${PAGE}/message_attachments`, { body: { attachment_id: 'att-42' } });
  });

  it('sends text to the customer through the Page, as a response, by Bearer token', async () => {
    const result = await sender('messenger').sendText(PSID, 'It is in stock.');
    expect(result.externalId).toBe('m_sent-1');
    const call = graph.calls[0]!;
    expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(call.query)).not.toContain(TOKEN);
    expect(call.json).toEqual({
      recipient: { id: PSID },
      messaging_type: 'RESPONSE',
      message: { text: 'It is in stock.' },
    });
  });

  it('uploads a file first, sends it by attachment id, then the caption as text', async () => {
    await sender('messenger').sendMedia(PSID, {
      kind: 'document',
      bytes: new TextEncoder().encode('%PDF-1.7 invoice'),
      mime: 'application/pdf',
      filename: 'invoice-12.pdf',
      caption: 'Your invoice',
    });
    expect(graph.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST ${PAGE}/message_attachments`,
      `POST ${PAGE}/messages`,
      `POST ${PAGE}/messages`,
    ]);
    const raw = graph.calls[0]!.raw.toString('utf8');
    expect(raw).toContain('"type":"file"');
    expect(raw).toContain('filename="invoice-12.pdf"');
    expect(raw).not.toContain('name="platform"');
    expect(graph.calls[1]!.json).toMatchObject({
      message: { attachment: { type: 'file', payload: { attachment_id: 'att-42' } } },
    });
    expect(graph.calls[2]!.json).toMatchObject({ message: { text: 'Your invoice' } });
  });

  it('marks an Instagram upload for Instagram, and refuses files on Instagram', async () => {
    await sender('instagram').sendMedia(PSID, {
      kind: 'image',
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/jpeg',
    });
    expect(graph.calls[0]!.raw.toString('utf8')).toContain('name="platform"');
    graph.reset();
    const error = await sender('instagram')
      .sendMedia(PSID, { kind: 'document', bytes: new Uint8Array([1]), mime: 'application/pdf' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChannelSendError);
    expect((error as ChannelSendError).error).toMatchObject({ retry: 'no' });
    expect((error as Error).message).toBe(
      'Instagram does not accept files. Send an image, a video or an audio file.',
    );
    expect(graph.calls).toHaveLength(0);
  });

  it('reads a Messenger name and an Instagram name and username', async () => {
    graph.on('GET', PSID, (call) => ({
      body: String(call.query.fields).includes('username')
        ? { name: 'Riya Sharma', username: 'riya.styles' }
        : { first_name: 'Riya', last_name: 'Sharma' },
    }));
    expect(await sender('messenger').profile(PSID)).toEqual({
      name: 'Riya Sharma',
      username: null,
    });
    expect(await sender('instagram').profile(PSID)).toEqual({
      name: 'Riya Sharma',
      username: 'riya.styles',
    });
  });

  describe('AC: errors map to plain words in the channel’s name', () => {
    const rows: [number, string, string, string][] = [
      [10, 'no', 'unchanged', 'The customer has to write first.'],
      [551, 'no', 'unchanged', 'blocked the Page'],
      [613, 'backoff', 'unchanged', 'limiting how fast'],
      [4, 'backoff', 'unchanged', 'limiting how fast'],
      [1200, 'backoff', 'unchanged', 'It will be retried'],
      [190, 'no', 'needs_attention', 'reconnect the channel'],
      [200, 'no', 'needs_attention', 'reconnect the channel'],
    ];
    for (const [code, retry, channelState, words] of rows) {
      it(`Meta ${code}`, async () => {
        graph.on('POST', `${PAGE}/messages`, { status: 400, body: graphError(code, 'Meta text') });
        const error = (await sender('instagram')
          .sendText(PSID, 'hi')
          .catch((e: unknown) => e)) as ChannelSendError;
        expect(error).toBeInstanceOf(ChannelSendError);
        expect(error.error).toMatchObject({ code, retry, channelState });
        expect(error.message).toContain(words);
        expect(error.cause).toBeInstanceOf(MetaApiError);
      });
    }

    it('names Messenger or Instagram, and gives an unknown code one retry', () => {
      expect(mapMessagingErrorCode('messenger', 613).message).toContain('Messenger');
      expect(mapMessagingErrorCode('instagram', 613).message).toContain('Instagram');
      expect(mapMessagingErrorCode('messenger', 99999)).toMatchObject({ retry: 'once' });
    });
  });
});

describe('downloadMetaCdnMedia', () => {
  const serve = (body: string, type = 'image/jpeg') => {
    const calls: { url: string; auth: string | null }[] = [];
    const fetchFn: typeof fetch = (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return Promise.resolve(new Response(body, { headers: { 'content-type': type } }));
    };
    return { calls, fetchFn };
  };

  it('downloads the CDN file without any token and hashes it', async () => {
    const meta = serve('jpeg-bytes', 'image/JPEG; charset=binary');
    const media = await downloadMetaCdnMedia({
      url: 'https://lookaside.fbsbx.com/x',
      maxBytes: 1024,
      fetch: meta.fetchFn,
    });
    expect(media.mime).toBe('image/jpeg');
    expect(media.bytes.toString()).toBe('jpeg-bytes');
    expect(media.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.calls[0]!.auth).toBeNull();
  });

  it('refuses a file over the limit and anything that is not an http(s) URL', async () => {
    const meta = serve('x'.repeat(50));
    await expect(
      downloadMetaCdnMedia({ url: 'https://cdn.test/a', maxBytes: 10, fetch: meta.fetchFn }),
    ).rejects.toBeInstanceOf(MediaTooLargeError);
    await expect(
      downloadMetaCdnMedia({ url: 'file:///etc/passwd', maxBytes: 10, fetch: meta.fetchFn }),
    ).rejects.toBeInstanceOf(MetaApiError);
    expect(meta.calls).toHaveLength(1);
  });
});
