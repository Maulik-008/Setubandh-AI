import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Recorded Meta webhook payloads (M1-17): `fixtures/meta/<channel>/<name>.json`. Written from
 * Meta's documented examples; real recordings from the Meta setup replace or join them, and the
 * tests read whatever is there.
 */
const root = (channel: string) =>
  fileURLToPath(new URL(`../fixtures/meta/${channel}/`, import.meta.url));

export function metaFixtureNames(channel: 'whatsapp' | 'messenger' | 'instagram'): string[] {
  return readdirSync(root(channel))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();
}

export function metaFixture(
  channel: 'whatsapp' | 'messenger' | 'instagram',
  name: string,
): unknown {
  return JSON.parse(readFileSync(`${root(channel)}${name}.json`, 'utf8')) as unknown;
}
