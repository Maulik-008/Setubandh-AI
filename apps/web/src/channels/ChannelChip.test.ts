import { describe, expect, it } from 'vitest';
import { windowRing } from './ChannelChip';

const now = new Date('2026-06-01T12:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

describe('windowRing', () => {
  it('is open with the fraction of 24 hours left', () => {
    expect(windowRing('whatsapp', at(12), now)).toEqual({ tone: 'open', remaining: 0.5 });
  });

  it('turns to warning under two hours', () => {
    const ring = windowRing('instagram', at(1.5), now);
    expect(ring.tone).toBe('warning');
    expect(ring.remaining).toBeCloseTo(1.5 / 24);
  });

  it('is closed once the window has passed, and none before any message', () => {
    expect(windowRing('messenger', at(-1), now)).toEqual({ tone: 'closed', remaining: 0 });
    expect(windowRing('messenger', null, now)).toEqual({ tone: 'none', remaining: 0 });
  });
});
