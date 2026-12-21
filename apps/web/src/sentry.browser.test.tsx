import { describe, expect, it } from 'vitest';
import { sentryConfigFromPage } from './sentry';

const page = (dsn: string, release = '') =>
  new DOMParser().parseFromString(
    `<html><head><meta name="sentry-dsn" content="${dsn}"><meta name="sentry-release" content="${release}"></head></html>`,
    'text/html',
  );

// M1-34: the browser reports errors only when the container filled in a real DSN.
describe('sentryConfigFromPage', () => {
  it('is off with the unfilled template text (dev, tests, e2e preview)', () => {
    expect(sentryConfigFromPage(page('{{env `SENTRY_DSN` | html}}'))).toBeNull();
  });

  it('is off when the DSN is empty, missing or not https', () => {
    expect(sentryConfigFromPage(page(''))).toBeNull();
    expect(
      sentryConfigFromPage(new DOMParser().parseFromString('<p></p>', 'text/html')),
    ).toBeNull();
    expect(sentryConfigFromPage(page('http://key@sentry.test/1'))).toBeNull();
  });

  it('reads the DSN and release the container filled in', () => {
    expect(sentryConfigFromPage(page('https://key@o1.ingest.sentry.io/42', 'v1.2.3'))).toEqual({
      dsn: 'https://key@o1.ingest.sentry.io/42',
      release: 'v1.2.3',
    });
  });

  it('leaves out a release that is still template text', () => {
    expect(
      sentryConfigFromPage(page('https://key@o1.ingest.sentry.io/42', '{{env `SENTRY_RELEASE`}}')),
    ).toEqual({ dsn: 'https://key@o1.ingest.sentry.io/42' });
  });
});
