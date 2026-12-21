import { describe, expect, it } from 'vitest';
import { avatarName } from './avatarName';

describe('avatarName', () => {
  it('keeps only the words that start with a letter', () => {
    expect(avatarName('Visitor #1239')).toBe('Visitor');
    expect(avatarName('Asha  Mehta')).toBe('Asha Mehta');
    expect(avatarName('Ánia 2 Łukasz')).toBe('Ánia Łukasz');
  });

  it('returns an empty name when nothing starts with a letter', () => {
    expect(avatarName('+91 98765 43210')).toBe('');
    expect(avatarName('')).toBe('');
    expect(avatarName(null)).toBe('');
  });
});
