import { describe, expect, it } from 'vitest';
import { CONTACT_NAME_MAX, CONTACT_TAGS_MAX, updateContactRequestSchema } from '../src';

const parse = (body: unknown) => updateContactRequestSchema.safeParse(body);

describe('contact edits (M1-27)', () => {
  it('trims the name and keeps tags as first written, dropping repeats in another case', () => {
    const result = parse({ name: '  Riya S  ', tags: [' VIP ', 'vip', 'Bridal', 'bridal '] });
    expect(result.data).toEqual({ name: 'Riya S', tags: ['VIP', 'Bridal'] });
  });

  it('accepts the tags alone, including an empty list', () => {
    expect(parse({ tags: [] }).data).toEqual({ tags: [] });
  });

  it('refuses an empty body, an empty or long name, long or too many tags, unknown fields', () => {
    expect(parse({}).success).toBe(false);
    expect(parse({ name: '   ' }).success).toBe(false);
    expect(parse({ name: 'a'.repeat(CONTACT_NAME_MAX + 1) }).success).toBe(false);
    expect(parse({ tags: ['x'.repeat(33)] }).success).toBe(false);
    expect(parse({ tags: [' '] }).success).toBe(false);
    expect(
      parse({ tags: Array.from({ length: CONTACT_TAGS_MAX + 1 }, (_, i) => `t${i}`) }).success,
    ).toBe(false);
    expect(parse({ name: 'A', phone: '+91' }).success).toBe(false);
  });
});
