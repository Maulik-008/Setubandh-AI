import { useTopNavRenderMode } from '@astryxdesign/core/TopNav';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Slot {
  element: HTMLElement | null;
  setElement: (element: HTMLElement | null) => void;
}
const SlotContext = createContext<Slot | null>(null);

/** Wrap the app shell: the page inside names itself, the top bar outside shows it. */
export function PageHeaderProvider({ children }: { children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const slot = useMemo(() => ({ element, setElement }), [element]);
  return <SlotContext value={slot}>{children}</SlotContext>;
}

/**
 * Where the title lands: put it in the top bar's heading, once per shell. On a phone Astryx draws
 * that heading a second time inside the menu drawer; the copy there stays empty, or it would take
 * the title with it when the drawer closes. The width is capped so a long name is cut short
 * instead of pushing the bar's controls onto a second row.
 */
export function PageHeaderSlot() {
  const slot = useContext(SlotContext);
  if (useTopNavRenderMode() === 'drawer') return null;
  return (
    <span
      ref={slot?.setElement}
      className="flex min-w-0 flex-1 items-center lg:max-w-sm xl:max-w-xl"
    />
  );
}

/**
 * The page's own title and one mono line of context, drawn in the shell's top bar (redesign
 * phase 7), so content starts right under it. It is the page's `<h1>`: render exactly one per
 * page. Outside a shell it renders where it stands.
 */
export function PageHeader({ title, context }: { title: string; context?: ReactNode }) {
  const slot = useContext(SlotContext);
  const header = (
    <span className="flex min-w-0 flex-col" data-testid="page-header">
      <h1 className="truncate text-[17px] leading-[1.35] font-semibold tracking-tight text-primary">
        {title}
      </h1>
      {context ? (
        <span className="truncate font-mono text-[11px] leading-[1.4] text-secondary tabular-nums">
          {context}
        </span>
      ) : null}
    </span>
  );
  if (!slot) return header;
  return slot.element ? createPortal(header, slot.element) : null;
}
