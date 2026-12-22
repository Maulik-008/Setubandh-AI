import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The Content-Security-Policy an app's Caddy snippet sends (M1-33), with the storage host and the
 * Sentry host filled in as Caddy does from MEDIA_ORIGIN and SENTRY_ORIGIN. Used by the e2e preview servers and the unit test, so the
 * tested policy is the shipped one.
 * @param {'web' | 'admin'} app
 * @param {string} [mediaOrigin]
 * @param {string} [sentryOrigin] Sentry's ingest host (M1-34); empty while Sentry is off.
 * @returns {string}
 */
export function cspFor(app, mediaOrigin = '', sentryOrigin = '') {
  const snippet = readFileSync(join(here, `${app}.caddy`), 'utf8');
  const match = /^header Content-Security-Policy "([^"]+)"$/m.exec(snippet);
  if (!match) throw new Error(`No Content-Security-Policy line in ${app}.caddy`);
  return match[1]
    .replaceAll('{$MEDIA_ORIGIN}', mediaOrigin)
    .replaceAll('{$SENTRY_ORIGIN}', sentryOrigin)
    .replace(/ {2,}/g, ' ')
    .replace(/ ;/g, ';');
}

/**
 * The directives of a policy, by name.
 * @param {string} policy
 * @returns {Record<string, string[]>}
 */
export function cspDirectives(policy) {
  return Object.fromEntries(
    policy
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map(([name, ...values]) => [name, values]),
  );
}
