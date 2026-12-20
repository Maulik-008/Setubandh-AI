import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A real P-256 VAPID pair (base64url), as `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` expect. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  return { publicKey: point.toString('base64url'), privateKey: jwk.d! };
}

/**
 * A browser's side of a push subscription: the keys the browser would hand the server, and the
 * private half the browser keeps to decrypt (RFC 8291).
 */
export interface FakeBrowserSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The receiver's ECDH key, to decrypt what arrives. */
  ecdh: ReturnType<typeof createECDH>;
  authSecret: Buffer;
}

/** One request the fake push service received. */
export interface FakePushDelivery {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  receivedAt: number;
}

export interface FakePushService {
  url: string;
  deliveries: FakePushDelivery[];
  /** A new subscription on this service, answered with `status` (201 by default). */
  subscribe(status?: number): FakeBrowserSubscription;
  reset(): void;
  close(): Promise<void>;
}

/** A local push service (the role of FCM or Mozilla autopush) that records what it is sent. */
export async function startFakePushService(): Promise<FakePushService> {
  const statuses = new Map<string, number>();
  const deliveries: FakePushDelivery[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      deliveries.push({
        path,
        headers: req.headers,
        body: Buffer.concat(chunks),
        receivedAt: Date.now(),
      });
      res.writeHead(statuses.get(path) ?? 404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    deliveries,
    subscribe(status = 201) {
      const path = `/push/${randomBytes(12).toString('hex')}`;
      statuses.set(path, status);
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const authSecret = randomBytes(16);
      return {
        endpoint: `${url}${path}`,
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: authSecret.toString('base64url'),
        ecdh,
        authSecret,
      };
    },
    reset() {
      deliveries.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
