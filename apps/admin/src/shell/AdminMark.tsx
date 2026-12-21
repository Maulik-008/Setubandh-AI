import { BrandLockup } from '@setubandh/ui';

/**
 * The lockup with an "Admin" tag (redesign phase 6), so staff always know they are in the
 * platform realm and not in a customer's workspace. Violet marks admin across this app.
 */
export function AdminMark() {
  return (
    <span className="inline-flex items-center gap-2">
      <BrandLockup size="sm" />{' '}
      <span className="rounded-full bg-chip-violet/15 px-2 py-0.5 font-mono text-[11px] tracking-wider text-chip-violet-ink uppercase">
        Admin
      </span>
    </span>
  );
}
