import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { LineIcon } from '../LineIcon';
import { CATEGORY_CLASSES } from '../palette';
import type { CategoryHue } from '../theme/tokens';

export type StatTileVariant = 'featured' | 'secondary' | 'minimal';

/** Static frame classes per family (Paper & Pastel rule 12: three tile families, never a wall). */
const FRAME: Record<StatTileVariant, string> = {
  featured: 'rounded-[28px] p-6',
  secondary: 'rounded-[24px] border border-border bg-surface-1 p-5',
  minimal: 'rounded-[18px] px-1 py-2',
};
const VALUE: Record<StatTileVariant, string> = {
  featured: 'text-[44px] leading-none',
  secondary: 'text-[28px] leading-none',
  minimal: 'text-[22px] leading-none',
};

/**
 * One figure with its label (redesign phase 0). `featured` sits on its hue's tint, `secondary`
 * on the surface ramp with a hairline, `minimal` on the canvas. The number is Geist Mono with
 * tabular figures; the label is a mono eyebrow. `hint` is one quiet line under the number.
 */
export function StatTile({
  label,
  value,
  hint,
  hue = 'blue',
  icon,
  variant = 'secondary',
  testId,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  hue?: CategoryHue;
  icon?: LucideIcon;
  variant?: StatTileVariant;
  testId?: string;
}) {
  const palette = CATEGORY_CLASSES[hue];
  const frame = variant === 'featured' ? [FRAME.featured, palette.tint].join(' ') : FRAME[variant];
  return (
    <section className={['flex min-w-0 flex-col gap-3', frame].join(' ')} data-testid={testId}>
      <span className="flex items-center gap-2">
        {icon ? (
          <span
            className={[
              'grid size-7 shrink-0 place-items-center rounded-full text-[14px]',
              variant === 'featured' ? 'bg-on-tint' : palette.chip,
              palette.glyph,
            ].join(' ')}
            aria-hidden
          >
            <LineIcon icon={icon} />
          </span>
        ) : null}
        <span className="font-mono text-[11px] tracking-wider text-secondary uppercase">
          {label}
        </span>
      </span>
      <span
        className={[
          'font-mono font-medium tracking-tight text-primary tabular-nums',
          VALUE[variant],
        ].join(' ')}
      >
        {value}
      </span>
      {hint ? <span className="text-[13px] text-pretty text-secondary">{hint}</span> : null}
    </section>
  );
}
