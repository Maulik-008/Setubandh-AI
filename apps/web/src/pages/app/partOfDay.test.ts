import { describe, expect, it } from 'vitest';
import { partOfDay } from './HomePage';

describe('partOfDay', () => {
  it('splits the day at noon and 5 pm', () => {
    expect(partOfDay(0)).toBe('morning');
    expect(partOfDay(11)).toBe('morning');
    expect(partOfDay(12)).toBe('afternoon');
    expect(partOfDay(16)).toBe('afternoon');
    expect(partOfDay(17)).toBe('evening');
    expect(partOfDay(23)).toBe('evening');
  });
});
