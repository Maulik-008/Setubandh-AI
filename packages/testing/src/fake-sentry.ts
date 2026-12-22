import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync, inflateSync } from 'node:zlib';

/** One item of a Sentry envelope as the fake ingest received it. */
export interface FakeSentryItem {
  type: string;
  payload: Record<string, unknown>;
  /** The whole request body as text, to assert what never left the process. */
  raw: string;
}

export interface FakeSentry {
  /** A DSN pointing at this server (project 1). */
  dsn: string;
  items: FakeSentryItem[];
  /** Error events only. */
  events: () => Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

/**
 * A Sentry ingest stand-in (M1-34): accepts envelopes at /api/1/envelope/ and keeps their items,
 * so tests can check what the real SDK would send after scrubbing.
 */
export async function startFakeSentry(): Promise<FakeSentry> {
  const items: FakeSentryItem[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body = Buffer.concat(chunks);
      const encoding = req.headers['content-encoding'];
      if (encoding === 'gzip') body = gunzipSync(body);
      else if (encoding === 'deflate') body = inflateSync(body);
      const raw = body.toString('utf8');
      const lines = raw.split('\n').filter(Boolean);
      // Line 0 is the envelope header, then pairs of item header and payload.
      for (let i = 1; i + 1 < lines.length; i += 2) {
        const header = JSON.parse(lines[i]!) as { type: string };
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(lines[i + 1]!) as Record<string, unknown>;
        } catch {
          // Attachments are not JSON; keep the item without a payload.
        }
        items.push({ type: header.type, payload, raw });
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    dsn: `http://publickey@127.0.0.1:${port}/1`,
    items,
    events: () => items.filter((item) => item.type === 'event').map((item) => item.payload),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
