import { windowState, type WindowState, type WindowSubject } from '@setubandh/shared';
import { useEffect, useState } from 'react';

/** How often the countdown refreshes; the switch at the exact end has its own timer. */
const TICK_MS = 30_000;
/** setTimeout's largest delay. */
const MAX_DELAY = 2 ** 31 - 1;

/**
 * The messaging window of a conversation, kept current (M1-22): it re-reads the clock every 30
 * seconds and once more the moment the window ends, so the composer switches without a reload.
 */
export function useWindow(subject: WindowSubject | null): WindowState | null {
  const [now, setNow] = useState(() => new Date());
  const expiresAt = subject?.windowExpiresAt ? new Date(subject.windowExpiresAt).getTime() : null;

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), TICK_MS);
    const left = expiresAt === null ? -1 : expiresAt - Date.now();
    const end =
      left > 0 && left < MAX_DELAY ? setTimeout(() => setNow(new Date()), left + 50) : null;
    return () => {
      clearInterval(tick);
      if (end) clearTimeout(end);
    };
  }, [expiresAt]);

  return subject ? windowState(subject, now) : null;
}

/** "18 h" / "45 min" / "2 days": the larger unit that is at least 1. */
export function windowSpan(ms: number): { unit: 'days' | 'hours' | 'minutes'; count: number } {
  const minutes = Math.max(1, Math.floor(Math.abs(ms) / 60_000));
  if (minutes < 60) return { unit: 'minutes', count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { unit: 'hours', count: hours };
  return { unit: 'days', count: Math.floor(hours / 24) };
}
