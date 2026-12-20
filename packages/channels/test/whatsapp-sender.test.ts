import { graphError, startFakeGraph, type FakeGraph } from '@setubandh/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ChannelSendError,
  GraphClient,
  MetaApiError,
  TIMEOUT_ERROR,
  WHATSAPP_ERROR_TABLE,
  WhatsAppSender,
} from '../src/index';

// M1-17: sending over the Graph client, against a fake Graph API server.
const PNID = '106540352242922';
const TOKEN = 'EAAG-business-token';
const TO = '919812345678';

describe('WhatsAppSender (requirements §10.5)', () => {
  let graph: FakeGraph;
  let sender: WhatsAppSender;

  beforeAll(async () => {
    graph = await startFakeGraph();
  });
  afterAll(() => graph.close());
  beforeEach(() => {
    graph.reset();
    sender = new WhatsAppSender(new GraphClient({ baseUrl: graph.url, version: 'v24.0' }), {
      phoneNumberId: PNID,
      accessToken: TOKEN,
    });
    graph.on('POST', `${PNID}/messages`, () => ({
      body: {
        messaging_product: 'whatsapp',
        messages: [{ id: `wamid.sent-${graph.calls.length}` }],
      },
    }));
  });

  const lastJson = () => graph.calls.at(-1)!.json;

  describe('request shapes', () => {
    it('sends text with reply context, by Bearer token, to the configured version', async () => {
      const result = await sender.sendText(TO, 'It is in stock.', {
        replyToExternalId: 'wamid.in-1',
      });
      expect(result.externalId).toMatch(/^wamid\.sent-/);
      const call = graph.calls[0]!;
      expect(call.version).toBe('v24.0');
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(JSON.stringify(call.query)).not.toContain(TOKEN);
      expect(call.json).toEqual({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: TO,
        type: 'text',
        text: { body: 'It is in stock.', preview_url: false },
        context: { message_id: 'wamid.in-1' },
      });
    });

    it('sends text without context when it is not a reply', async () => {
      await sender.sendText(TO, 'Hello');
      expect(lastJson()).not.toHaveProperty('context');
    });

    it('uploads media bytes first (multipart), then sends by media id', async () => {
      graph.on('POST', `${PNID}/media`, { body: { id: 'media-777' } });
      const bytes = new TextEncoder().encode('%PDF-1.7 invoice');
      await sender.sendMedia(TO, {
        kind: 'document',
        bytes,
        mime: 'application/pdf',
        filename: 'invoice-12.pdf',
        caption: 'Your invoice',
      });
      expect(graph.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        `POST ${PNID}/media`,
        `POST ${PNID}/messages`,
      ]);
      const upload = graph.calls[0]!;
      expect(String(upload.headers['content-type'])).toMatch(/^multipart\/form-data; boundary=/);
      const raw = upload.raw.toString('utf8');
      expect(raw).toContain('name="messaging_product"');
      expect(raw).toContain('whatsapp');
      expect(raw).toContain('filename="invoice-12.pdf"');
      expect(raw).toContain('%PDF-1.7 invoice');
      expect(lastJson()).toMatchObject({
        type: 'document',
        document: { id: 'media-777', caption: 'Your invoice', filename: 'invoice-12.pdf' },
      });
    });

    it('drops captions where WhatsApp does not allow them (audio, sticker)', async () => {
      graph.on('POST', `${PNID}/media`, { body: { id: 'media-1' } });
      await sender.sendMedia(TO, {
        kind: 'audio',
        bytes: new Uint8Array([1, 2]),
        mime: 'audio/ogg',
        caption: 'ignored',
      });
      expect(lastJson()).toMatchObject({ type: 'audio', audio: { id: 'media-1' } });
      expect((lastJson() as { audio: object }).audio).not.toHaveProperty('caption');
    });

    it('turns body variables into template components, in numeric order', async () => {
      await sender.sendTemplate(TO, {
        name: 'order_update',
        language: 'en',
        variables: { '2': 'KT-1042', '1': 'Riya', '10': 'tenth' },
      });
      expect(lastJson()).toMatchObject({
        type: 'template',
        template: {
          name: 'order_update',
          language: { code: 'en' },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: 'Riya' },
                { type: 'text', text: 'KT-1042' },
                { type: 'text', text: 'tenth' },
              ],
            },
          ],
        },
      });
    });

    it('sends header and body parameters in order, named ones with parameter_name (M1-22)', async () => {
      await sender.sendTemplate(TO, {
        name: 'shipping',
        language: 'en',
        parameters: [
          { part: 'header', key: '1', value: 'A-104' },
          { part: 'body', key: 'first_name', value: 'Riya' },
          { part: 'body', key: 'eta', value: 'Friday' },
        ],
      });
      expect((lastJson() as { template: object }).template).toEqual({
        name: 'shipping',
        language: { code: 'en' },
        components: [
          { type: 'header', parameters: [{ type: 'text', text: 'A-104' }] },
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Riya', parameter_name: 'first_name' },
              { type: 'text', text: 'Friday', parameter_name: 'eta' },
            ],
          },
        ],
      });
    });

    it('sends a template without components when it has no variables', async () => {
      await sender.sendTemplate(TO, { name: 'hello_world', language: 'en_US' });
      expect((lastJson() as { template: object }).template).not.toHaveProperty('components');
    });

    it('marks a customer message as read', async () => {
      graph.on('POST', `${PNID}/messages`, { body: { success: true } });
      await sender.markRead('wamid.in-9');
      expect(lastJson()).toEqual({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: 'wamid.in-9',
      });
    });
  });

  describe('AC: each mapped error gives the agreed message, retry and channel state', () => {
    for (const [code, row] of Object.entries(WHATSAPP_ERROR_TABLE)) {
      it(`Meta ${code}`, async () => {
        graph.on('POST', `${PNID}/messages`, {
          status: 400,
          body: graphError(Number(code), `(#${code}) Meta's own text`),
        });
        const error = await sender.sendText(TO, 'hi').catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ChannelSendError);
        const sendError = error as ChannelSendError;
        expect(sendError.error).toEqual({ code: Number(code), ...row });
        expect(sendError.message).toBe(row.message);
        expect(sendError.fbtraceId).toBe('AbCdEfFakeTrace');
        expect(sendError.cause).toBeInstanceOf(MetaApiError);
      });
    }

    it('spot-checks the agreed rows', () => {
      expect(WHATSAPP_ERROR_TABLE[131047]).toMatchObject({
        retry: 'no',
        channelState: 'unchanged',
      });
      expect(WHATSAPP_ERROR_TABLE[131048]?.retry).toBe('later');
      expect(WHATSAPP_ERROR_TABLE[130429]?.retry).toBe('backoff');
      expect(WHATSAPP_ERROR_TABLE[132015]?.message).toBe(
        'This template is paused by WhatsApp because of low quality. Choose another template.',
      );
      expect(WHATSAPP_ERROR_TABLE[190]).toMatchObject({
        channelState: 'needs_attention',
        retry: 'no',
      });
    });

    it('an unknown code gets the generic message and one retry', async () => {
      graph.on('POST', `${PNID}/messages`, { status: 400, body: graphError(999_001) });
      const error = (await sender.sendText(TO, 'hi').catch((e: unknown) => e)) as ChannelSendError;
      expect(error.error).toEqual({
        code: 999_001,
        message:
          'WhatsApp refused this message (error 999001). Try again, or contact support if it keeps happening.',
        channelState: 'unchanged',
        retry: 'once',
      });
      expect(error.retryable).toBe(true);
    });

    it('a failed media upload is mapped the same way', async () => {
      graph.on('POST', `${PNID}/media`, { status: 401, body: graphError(190, 'Token expired') });
      const error = (await sender
        .sendMedia(TO, { kind: 'image', bytes: new Uint8Array([1]), mime: 'image/png' })
        .catch((e: unknown) => e)) as ChannelSendError;
      expect(error.error.channelState).toBe('needs_attention');
      expect(graph.calls.filter((c) => c.path.endsWith('/messages'))).toEqual([]);
    });
  });

  it('counts the timeout as retryable (with backoff)', async () => {
    const slow = new WhatsAppSender(
      new GraphClient({ baseUrl: graph.url, version: 'v24.0', timeoutMs: 100 }),
      { phoneNumberId: PNID, accessToken: TOKEN },
    );
    graph.on('POST', `${PNID}/messages`, { delayMs: 500, body: { messages: [{ id: 'late' }] } });
    const error = (await slow.sendText(TO, 'hi').catch((e: unknown) => e)) as ChannelSendError;
    expect(error).toBeInstanceOf(ChannelSendError);
    expect(error.error).toEqual(TIMEOUT_ERROR);
    expect(error.retryable).toBe(true);
  });

  it('uses a 10-second timeout by default', () => {
    const client = new GraphClient({ baseUrl: graph.url, version: 'v24.0' });
    expect((client as unknown as { timeoutMs: number }).timeoutMs).toBe(10_000);
  });
});
