import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { migrate } from '@setubandh/db';
import { adminQuery } from '@setubandh/testing';
import {
  createTestDatabase,
  type CreateTestAppOptions,
  type TestDatabase,
} from '@setubandh/testing';
import { inject } from 'vitest';
import { CLOCK, type Clock } from '../../src/core/clock';
import { MAIL_TRANSPORT, type MailMessage, type MailTransport } from '../../src/core/mailer';
import { BREACHED_PASSWORDS, type BreachedPasswordChecker } from '../../src/modules/auth';
import { bootApi } from './app';

/** A clock tests can move forward (lockout windows, link expiry). */
export class FakeClock implements Clock {
  private offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  advance(ms: number): void {
    this.offsetMs += ms;
  }
}

/** Captures emails instead of sending them; tests read links from here. */
export class Outbox implements MailTransport {
  readonly messages: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.messages.push(message);
    return Promise.resolve();
  }
  lastTo(address: string): MailMessage | undefined {
    return this.messages.filter((m) => m.to === address).at(-1);
  }
  /** The token from the last link sent to `address` (…?token=xyz). */
  tokenFor(address: string): string {
    const text = this.lastTo(address)?.text ?? '';
    const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(text);
    if (!match?.[1]) throw new Error(`No link with a token was sent to ${address}`);
    return match[1];
  }
}

export interface AuthTestApp {
  app: NestFastifyApplication;
  db: TestDatabase;
  clock: FakeClock;
  outbox: Outbox;
  breached: Set<string>;
  close: () => Promise<void>;
}

export interface BootAuthApiOptions {
  /** Extra environment values (e.g. Meta secrets, a fake Graph API URL). */
  env?: Record<string, string>;
  /** Signup mode after migrating (M1-31). Default `open`, so tests can sign up freely. */
  signupMode?: 'open' | 'invite_code';
  /** More provider overrides (log capture, fake queues, …), applied after the defaults. */
  override?: CreateTestAppOptions['override'];
}

/** Real API + real Postgres (fresh migrated database) + real Valkey, with fake mail and clock. */
export async function bootAuthApi(options: BootAuthApiOptions = {}): Promise<AuthTestApp> {
  const db = await createTestDatabase(inject('postgresUrl'));
  await migrate({ adminUrl: db.adminUrl, appUrl: db.appUrl });
  await adminQuery(db.adminUrl, `UPDATE system_settings SET value = $1 WHERE key = 'signup_mode'`, [
    JSON.stringify(options.signupMode ?? 'open'),
  ]);
  const clock = new FakeClock();
  const outbox = new Outbox();
  const breached = new Set<string>();
  const checker: BreachedPasswordChecker = {
    isBreached: (password) => Promise.resolve(breached.has(password)),
  };
  const s3 = inject('s3');
  const env = {
    DATABASE_URL: db.appUrl,
    REDIS_URL: inject('valkeyUrl'),
    // Real S3 (SeaweedFS) for the files module.
    S3_ENDPOINT: s3.endpoint,
    S3_BUCKET: s3.bucket,
    S3_ACCESS_KEY: s3.accessKey,
    S3_SECRET_KEY: s3.secretKey,
    ...options.env,
  };
  const app = await bootApi(env, (b) => {
    const base = b
      .overrideProvider(CLOCK)
      .useValue(clock)
      .overrideProvider(MAIL_TRANSPORT)
      .useValue(outbox)
      .overrideProvider(BREACHED_PASSWORDS)
      .useValue(checker);
    return options.override ? options.override(base) : base;
  });
  return {
    app,
    db,
    clock,
    outbox,
    breached,
    close: async () => {
      await app.close();
      await db.drop();
    },
  };
}

/** Pull the refresh cookie value out of a Set-Cookie header. */
export function refreshCookie(setCookie: string | string[] | undefined): string {
  const header = (Array.isArray(setCookie) ? setCookie : [setCookie ?? '']).find((c) =>
    c.startsWith('sb_refresh='),
  );
  const value = header?.split(';')[0]?.split('=')[1];
  if (!value) throw new Error('No sb_refresh cookie was set');
  return value;
}
