import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import { HELP_ARTICLES } from './articles';
import { HELP_SLUGS } from './slugs';

// M1-35: every on-screen label an article quotes is a real string in the app, so the articles
// cannot drift from the product's wording.

const lookup = (key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en);

const texts = (slug: (typeof HELP_SLUGS)[number]) => {
  const article = HELP_ARTICLES[slug];
  return [
    article.title,
    article.summary,
    ...article.sections.flatMap((s) => [
      s.heading,
      ...s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : 'steps' in b ? b.steps : b.list)),
    ]),
  ];
};

describe('help article copy (M1-35)', () => {
  it('has an article for every slug', () => {
    expect(Object.keys(HELP_ARTICLES).sort()).toEqual([...HELP_SLUGS].sort());
  });

  it.each(HELP_SLUGS)('%s quotes only labels that exist, without variables', (slug) => {
    const keys = texts(slug).flatMap((t) =>
      [...t.matchAll(/\[\[([\w.-]+)\]\]/g)].map((m) => m[1]!),
    );
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const value = lookup(key);
      expect(typeof value, key).toBe('string');
      expect(value as string, key).not.toMatch(/\{\{/);
    }
  });

  it.each(HELP_SLUGS)('%s has no em dashes and no stray brackets', (slug) => {
    for (const text of texts(slug)) {
      expect(text).not.toMatch(/—/);
      expect(text.replaceAll(/\[\[[\w.-]+\]\]/g, '')).not.toMatch(/\[|\]/);
    }
  });
});
