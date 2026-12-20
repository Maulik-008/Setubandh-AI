import type { ReactNode } from 'react';

/** Wide tables scroll sideways inside their section on a phone; the page never does. */
export function ScrollableTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="block min-w-2xl">{children}</span>
    </section>
  );
}
