import { useState } from 'react';

const NONE: ReadonlySet<string> = new Set();

/**
 * The ids that just appeared at one edge of a list that was already on screen: a new conversation
 * at the top, a new message at the end. The first load, another page at the other edge and a list
 * swapped for a different one are not arrivals.
 */
export function arrivals(
  previous: readonly string[],
  next: readonly string[],
  edge: 'start' | 'end',
): ReadonlySet<string> {
  if (previous.length === 0) return NONE;
  const known = new Set(previous);
  const fresh = new Set<string>();
  for (const id of edge === 'start' ? next : [...next].reverse()) {
    if (known.has(id)) return fresh;
    fresh.add(id);
  }
  // Nothing in common: this is another list.
  return NONE;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Which rows to animate in (redesign phase 7). `ids` must be memoised. A change of `key` (another
 * filter, still loading) starts over without animating; a refetch with the same rows changes
 * nothing. Call `clear` when the animation ends if rows can unmount and come back.
 */
export function useArrivals(
  ids: readonly string[],
  edge: 'start' | 'end',
  key: string,
): { fresh: ReadonlySet<string>; clear: () => void } {
  const [state, setState] = useState({ ids, key, fresh: NONE });
  if (state.key !== key || (state.ids !== ids && !sameIds(state.ids, ids))) {
    setState({ ids, key, fresh: state.key === key ? arrivals(state.ids, ids, edge) : NONE });
  }
  return { fresh: state.fresh, clear: () => setState((s) => ({ ...s, fresh: NONE })) };
}
