import type { ReactNode } from 'react';
import { CATEGORY_CLASSES } from '../palette';
import type { CategoryHue } from '../theme/tokens';

export type WindowRingTone = 'open' | 'warning' | 'closed' | 'none';

/** Static stroke colours per tone. Never concatenate a hue into a class (Tailwind must see it). */
const TONE_CLASS: Record<Exclude<WindowRingTone, 'open'>, string> = {
  warning: CATEGORY_CLASSES.amber.glyph,
  closed: 'text-secondary',
  none: 'text-secondary',
};

/**
 * The signature element (redesign phase 0): a thin ring that drains as the 24-hour messaging
 * window runs out, drawn around whatever sits inside (a channel chip or an avatar). The ring is
 * decoration only, so pair it with text that says the same ("2h left", "Window closed").
 *
 * - `remaining` is the fraction of the window left, 0 to 1 (ignored for `closed` and `none`).
 * - `open` draws in the item's own hue, `warning` (under 2 hours) in amber, `closed` as a dashed
 *   empty track, `none` (no window yet) as the plain track.
 */
export function WindowRing({
  remaining,
  tone,
  hue = 'blue',
  size = 28,
  children,
}: {
  remaining: number;
  tone: WindowRingTone;
  hue?: CategoryHue;
  size?: number;
  children?: ReactNode;
}) {
  const stroke = 2;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const shown = tone === 'open' || tone === 'warning' ? Math.min(1, Math.max(0, remaining)) : 0;
  const arcClass = tone === 'open' ? CATEGORY_CLASSES[hue].glyph : TONE_CLASS[tone];
  return (
    <span
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
      data-window-tone={tone}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="absolute inset-0 -rotate-90"
        aria-hidden
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          className={
            tone === 'closed'
              ? 'stroke-[var(--color-border-emphasized)]'
              : 'stroke-[var(--color-track)]'
          }
          strokeDasharray={tone === 'closed' ? '2 3' : undefined}
        />
        {shown > 0 ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - shown)}
            className={[
              'transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none',
              arcClass,
            ].join(' ')}
          />
        ) : null}
      </svg>
      {children}
    </span>
  );
}
