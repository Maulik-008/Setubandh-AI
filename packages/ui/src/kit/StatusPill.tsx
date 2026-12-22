import type { ReactNode } from 'react';

export type StatusPillTone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

/** Static classes per tone: pale status fill with its AA-safe ink, and the strong dot. */
const TONE: Record<StatusPillTone, { pill: string; dot: string }> = {
  success: { pill: 'bg-success-muted text-on-success-muted', dot: 'bg-success' },
  warning: { pill: 'bg-warning-muted text-on-warning-muted', dot: 'bg-warning' },
  error: { pill: 'bg-error-muted text-on-error-muted', dot: 'bg-error' },
  info: { pill: 'bg-info-muted text-on-info-muted', dot: 'bg-info' },
  neutral: { pill: 'bg-surface-3 text-primary', dot: 'bg-[var(--color-icon-gray)]' },
};

/**
 * A state in words inside a pastel pill (redesign phase 7): "Connected", "Suspended". The word
 * always carries the meaning; the dot and fill only repeat it. Astryx Badge stays for counts.
 * `isBusy` makes the dot breathe while the state is being checked (still for reduced motion).
 */
export function StatusPill({
  tone,
  isBusy = false,
  children,
}: {
  tone: StatusPillTone;
  isBusy?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={[
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap',
        TONE[tone].pill,
      ].join(' ')}
      data-tone={tone}
      data-busy={isBusy ? 'true' : undefined}
    >
      <span
        className={[
          'size-1.5 shrink-0 rounded-full',
          TONE[tone].dot,
          isBusy ? 'motion-safe:animate-breathe' : '',
        ].join(' ')}
        aria-hidden
      />
      {children}
    </span>
  );
}
