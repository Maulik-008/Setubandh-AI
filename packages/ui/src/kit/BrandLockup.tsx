/**
 * The Setubandh mark and wordmark (redesign phase 0). The mark is an ink disc holding a bridge
 * arc ("setu" is a bridge) with the cobalt logo dot. The wordmark sets the name in Geist Sans and
 * "AI" in Geist Mono. Pass `hasWordmark={false}` where only the mark fits; the name stays in
 * the accessible text either way.
 */
export function BrandLockup({
  size = 'md',
  hasWordmark = true,
}: {
  size?: 'sm' | 'md';
  hasWordmark?: boolean;
}) {
  const disc = size === 'sm' ? 'size-6' : 'size-8';
  const word = size === 'sm' ? 'text-[14px]' : 'text-[16px]';
  return (
    <span className="inline-flex items-center gap-2" data-testid="brand-lockup">
      <span
        className={[
          'relative grid shrink-0 place-items-center rounded-full bg-cta text-cta-foreground',
          disc,
        ].join(' ')}
        aria-hidden
      >
        <svg viewBox="0 0 24 24" className="size-[62%]" fill="none">
          <path
            d="M3.5 16.5c2.2-5.4 5-8 8.5-8s6.3 2.6 8.5 8"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M8 13.2v3.3M16 13.2v3.3M12 8.5v8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent ring-2 ring-[var(--color-background-body)]" />
      </span>
      {hasWordmark ? (
        <span
          className={[
            'leading-none font-semibold tracking-tight whitespace-nowrap text-primary',
            word,
          ].join(' ')}
        >
          {/* A real space, so the visible name matches "Setubandh AI" for voice control. */}
          Setubandh{' '}
          <span className="font-mono text-[0.72em] font-medium tracking-normal text-secondary">
            AI
          </span>
        </span>
      ) : (
        <span className="sr-only">Setubandh AI</span>
      )}
    </span>
  );
}
