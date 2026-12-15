import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One request the fake Graph API received (path without the version, e.g. `123/register`). */
export interface FakeGraphCall {
  method: string;
  path: string;
  version: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  /** Parsed JSON when the body was JSON; otherwise undefined. */
  json: unknown;
  /** The raw body (multipart uploads). */
  raw: Buffer;
}

export interface FakeGraphReply {
  status?: number;
  body?: unknown;
  /** Wait before answering (timeout tests). */
  delayMs?: number;
}

type Handler = (call: FakeGraphCall) => FakeGraphReply | Promise<FakeGraphReply>;

export interface FakeGraph {
  /** Use as `META_GRAPH_BASE_URL`. */
  url: string;
  calls: FakeGraphCall[];
  /** Answer `METHOD path` (exact path, or a RegExp on the path). Later registrations win. */
  on(method: string, path: string | RegExp, handler: Handler | FakeGraphReply): void;
  /** Forget handlers and recorded calls. */
  reset(): void;
  close(): Promise<void>;
}

/** Meta's error body, for handlers that refuse a call. */
export function graphError(code: number, message = 'Graph error', extra: object = {}) {
  return {
    error: { message, type: 'OAuthException', code, fbtrace_id: 'AbCdEfFakeTrace', ...extra },
  };
}

/**
 * A local stand-in for graph.facebook.com (M1-16, M1-17): records every call and answers from
 * registered handlers. Unknown routes get Meta's 400 "unsupported request" error.
 */
export async function startFakeGraph(): Promise<FakeGraph> {
  let handlers: { method: string; path: string | RegExp; handler: Handler }[] = [];
  const calls: FakeGraphCall[] = [];

  const server: Server = createServer((req, res) => {
    void (async () => {
      const call = await toCall(req);
      calls.push(call);
      const match = [...handlers]
        .reverse()
        .find(
          (h) =>
            h.method === call.method &&
            (typeof h.path === 'string' ? h.path === call.path : h.path.test(call.path)),
        );
      const reply = match
        ? await match.handler(call)
        : {
            status: 400,
            body: graphError(100, `Unsupported request: ${call.method} ${call.path}`),
          };
      if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
      if (res.destroyed) return;
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    on(method, path, handler) {
      handlers.push({
        method: method.toUpperCase(),
        path,
        handler: typeof handler === 'function' ? handler : () => handler,
      });
    },
    reset() {
      handlers = [];
      calls.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function toCall(req: IncomingMessage): Promise<FakeGraphCall> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks);
  const url = new URL(req.url ?? '/', 'http://fake-graph');
  const [, version = '', ...rest] = url.pathname.split('/');
  let json: unknown;
  if (String(req.headers['content-type'] ?? '').includes('application/json') && raw.length > 0) {
    json = JSON.parse(raw.toString('utf8'));
  }
  return {
    method: req.method ?? 'GET',
    path: rest.join('/'),
    version,
    query: Object.fromEntries(url.searchParams),
    headers: req.headers,
    json,
    raw,
  };
}
