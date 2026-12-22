import { describe, expect, it } from 'vitest';
import { arrivals } from './useArrivals';

const at = (edge: 'start' | 'end', previous: string[], next: string[]) => [
  ...arrivals(previous, next, edge),
];

describe('arrivals (redesign phase 7)', () => {
  it('finds new rows at the watched edge only', () => {
    expect(at('start', ['a', 'b'], ['n', 'a', 'b'])).toEqual(['n']);
    expect(at('end', ['a', 'b'], ['a', 'b', 'n', 'm'])).toEqual(['m', 'n']);
  });

  it('ignores another page at the far edge', () => {
    expect(at('start', ['a', 'b'], ['a', 'b', 'c'])).toEqual([]);
    expect(at('end', ['b', 'c'], ['a', 'b', 'c'])).toEqual([]);
  });

  it('ignores the first load and a different list', () => {
    expect(at('start', [], ['a', 'b'])).toEqual([]);
    expect(at('start', ['a'], ['x', 'y'])).toEqual([]);
  });

  it('ignores a row that only moved to the top', () => {
    expect(at('start', ['a', 'b'], ['b', 'a'])).toEqual([]);
  });
});
