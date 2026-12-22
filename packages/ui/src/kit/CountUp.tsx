import { useEffect, useState } from 'react';

const DURATION_MS = 500;
/** Figures that already counted up this session: coming back to a page does not replay them. */
const played = new Set<string>();

const shouldPlay = (id: string, value: number) =>
  value > 0 &&
  !played.has(id) &&
  !document.hidden &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that counts up once, the first time it is seen (redesign phase 7). Later changes, a
 * hidden tab and reduced motion show the value at once. `id` names the figure across pages.
 */
export function CountUp({
  id,
  value,
  format,
}: {
  id: string;
  value: number;
  format: (value: number) => string;
}) {
  const [progress, setProgress] = useState(() => (shouldPlay(id, value) ? 0 : 1));
  useEffect(() => {
    played.add(id);
    if (progress === 1) return;
    let frame = 0;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / DURATION_MS);
      setProgress(1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // Runs once per mount: `progress` is only read for its first value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return <>{format(Math.round(value * progress))}</>;
}
