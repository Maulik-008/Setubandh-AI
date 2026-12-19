import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  downloadWhatsAppMedia,
  GraphClient,
  MediaChecksumError,
  MediaTooLargeError,
  MetaApiError,
} from '../src/index';

// M1-18: copying inbound media out of Meta (lookup, then download with the token).
const TOKEN = 'EAAG-business-token';
const BYTES = Buffer.from('fake-jpeg-bytes');
const HEX = createHash('sha256').update(BYTES).digest('hex');

function fakeMeta(lookup: Record<string, unknown>, file: Response | (() => Response)) {
  const calls: { url: string; auth: string | null }[] = [];
  const fetchFn: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (url.includes('/v24.0/')) return Promise.resolve(Response.json(lookup));
    return Promise.resolve(typeof file === 'function' ? file() : file);
  };
  const graph = new GraphClient({
    baseUrl: 'https://graph.test',
    version: 'v24.0',
    fetch: fetchFn,
  });
  return { graph, calls, fetchFn };
}

const download = (meta: ReturnType<typeof fakeMeta>, maxBytes = 1024) =>
  downloadWhatsAppMedia(meta.graph, {
    mediaId: '555',
    token: TOKEN,
    maxBytes,
    fetch: meta.fetchFn,
  });

describe('downloadWhatsAppMedia', () => {
  it('looks the media up, downloads it with the token in the header and checks the hash', async () => {
    const meta = fakeMeta(
      { url: 'https://lookaside.test/m/555', mime_type: 'image/jpeg', sha256: HEX },
      new Response(BYTES, { headers: { 'content-type': 'image/jpeg' } }),
    );
    expect(await download(meta)).toEqual({ bytes: BYTES, mime: 'image/jpeg', sha256: HEX });
    expect(meta.calls.map((c) => c.url)).toEqual([
      'https://graph.test/v24.0/555',
      'https://lookaside.test/m/555',
    ]);
    for (const call of meta.calls) {
      expect(call.auth).toBe(`Bearer ${TOKEN}`);
      expect(call.url).not.toContain(TOKEN);
    }
  });

  it('accepts a base64 checksum and falls back to the response content type', async () => {
    const base64 = createHash('sha256').update(BYTES).digest('base64');
    const meta = fakeMeta(
      { url: 'https://lookaside.test/m/555', sha256: base64 },
      new Response(BYTES, { headers: { 'content-type': 'audio/ogg; codecs=opus' } }),
    );
    expect((await download(meta)).mime).toBe('audio/ogg');
  });

  it('refuses a file over the limit, from the announced size or while reading', async () => {
    const announced = fakeMeta(
      { url: 'https://lookaside.test/m/555', file_size: 4096 },
      new Response(BYTES),
    );
    await expect(download(announced)).rejects.toBeInstanceOf(MediaTooLargeError);
    expect(announced.calls).toHaveLength(1);
    const streamed = fakeMeta({ url: 'https://lookaside.test/m/555' }, new Response(BYTES));
    await expect(download(streamed, 4)).rejects.toBeInstanceOf(MediaTooLargeError);
  });

  it('fails on a checksum mismatch or a refused download', async () => {
    await expect(
      download(
        fakeMeta({ url: 'https://lookaside.test/m/555', sha256: 'abc' }, new Response(BYTES)),
      ),
    ).rejects.toBeInstanceOf(MediaChecksumError);
    await expect(
      download(
        fakeMeta({ url: 'https://lookaside.test/m/555' }, new Response('no', { status: 404 })),
      ),
    ).rejects.toBeInstanceOf(MetaApiError);
  });
});
