import { describe, expect, it } from 'vitest';
import {
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  stripQuery,
  type ScrubbableEvent,
} from '../src/index';

// M1-34 (rule 7): what Sentry receives never holds bodies, tokens, cookies, search text or row values.
const SECRET = 'hello from +919999999999';

class FakeDrizzleQueryError extends Error {
  constructor(
    readonly query: string,
    readonly params: unknown[],
    override readonly cause?: unknown,
  ) {
    super(`Failed query: ${query}\nparams: ${params.join(',')}`);
    this.name = 'DrizzleQueryError';
  }
}

function pgError(): Error {
  return Object.assign(new Error(`invalid input syntax for type uuid: "${SECRET}"`), {
    name: 'error',
    code: '22P02',
    routine: 'string_to_uuid',
  });
}

describe('scrubSentryEvent', () => {
  it('drops bodies, cookies, query strings and all but harmless headers', () => {
    const event: ScrubbableEvent = {
      request: {
        url: `https://app.example.com/v1/conversations?q=${encodeURIComponent(SECRET)}#x`,
        method: 'POST',
        query_string: `q=${SECRET}`,
        data: { text: SECRET },
        cookies: { refresh: 'token' },
        env: { REMOTE_ADDR: '1.2.3.4' },
        headers: {
          Authorization: 'Bearer eyJsecret',
          Cookie: 'refresh=token',
          'X-Workspace-Id': 'w1',
          'User-Agent': 'Mozilla/5.0',
          'x-request-id': 'r1',
        },
      },
    };
    const out = scrubSentryEvent(event);
    expect(out.request).toEqual({
      url: 'https://app.example.com/v1/conversations',
      method: 'POST',
      headers: { 'User-Agent': 'Mozilla/5.0', 'x-request-id': 'r1' },
    });
    expect(JSON.stringify(out)).not.toMatch(/secret|token|919999/i);
  });

  it('keeps only the user id', () => {
    const out = scrubSentryEvent({
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4', username: 'A' },
    });
    expect(out.user).toEqual({ id: 'u1' });
    expect(scrubSentryEvent({ user: { email: 'a@b.c' } }).user).toEqual({});
  });

  it('cuts query parameters from a failed query and replaces a database error message by its code', () => {
    const db = pgError();
    const failed = new FakeDrizzleQueryError('select 1 where id = $1', [SECRET], db);
    const event: ScrubbableEvent = {
      exception: {
        values: [
          { type: 'error', value: db.message },
          { type: 'DrizzleQueryError', value: failed.message },
        ],
      },
    };
    const out = scrubSentryEvent(event, failed);
    expect(out.exception?.values).toEqual([
      { type: 'error', value: 'error 22P02' },
      { type: 'DrizzleQueryError', value: 'DrizzleQueryError select 1 where id = $1' },
    ]);
    expect(JSON.stringify(out)).not.toContain('919999');
  });

  it('cuts params even without the thrown value', () => {
    const out = scrubSentryEvent({
      exception: { values: [{ value: `Failed query: select $1\nparams: ${SECRET}` }] },
    });
    expect(out.exception?.values?.[0]?.value).toBe('Failed query: select $1');
  });

  it('leaves an ordinary error message as it is', () => {
    const error = new Error('Cannot read properties of undefined');
    const out = scrubSentryEvent({ exception: { values: [{ value: error.message }] } }, error);
    expect(out.exception?.values?.[0]?.value).toBe('Cannot read properties of undefined');
  });

  it('scrubs the breadcrumbs on the event and drops console ones', () => {
    const out = scrubSentryEvent({
      breadcrumbs: [
        { category: 'console', message: SECRET },
        { category: 'fetch', data: { url: '/v1/x?token=abc', body: SECRET, status_code: 200 } },
      ],
    });
    expect(out.breadcrumbs).toEqual([
      { category: 'fetch', data: { url: '/v1/x', status_code: 200 } },
    ]);
  });
});

describe('scrubSentryBreadcrumb', () => {
  it('strips query strings from navigation and request URLs', () => {
    expect(
      scrubSentryBreadcrumb({
        category: 'navigation',
        message: '/app/inbox?q=Asha',
        data: { from: '/app/inbox?q=Asha', to: '/app/inbox/c1?view=mine' },
      }),
    ).toEqual({
      category: 'navigation',
      message: '/app/inbox',
      data: { from: '/app/inbox', to: '/app/inbox/c1' },
    });
    expect(
      scrubSentryBreadcrumb({
        category: 'http',
        data: { url: 'https://graph.facebook.com/v23.0/me?access_token=EAAB', method: 'GET' },
      }),
    ).toEqual({
      category: 'http',
      data: { url: 'https://graph.facebook.com/v23.0/me', method: 'GET' },
    });
  });

  it('drops request and response bodies', () => {
    expect(
      scrubSentryBreadcrumb({
        category: 'xhr',
        data: { url: '/v1/a', request_body: SECRET, response_body: SECRET, requestBody: SECRET },
      }),
    ).toEqual({ category: 'xhr', data: { url: '/v1/a' } });
  });

  it('drops console output', () => {
    expect(scrubSentryBreadcrumb({ category: 'console', message: SECRET })).toBeNull();
  });
});

describe('stripQuery', () => {
  it('keeps the path', () => {
    expect(stripQuery('/a/b')).toBe('/a/b');
    expect(stripQuery('/a#frag')).toBe('/a');
    expect(stripQuery('https://x.test/p?q=1')).toBe('https://x.test/p');
  });
});
