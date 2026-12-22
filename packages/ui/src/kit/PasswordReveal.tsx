import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface PasswordRevealLabels {
  /** The words on the pill. */
  show: string;
  hide: string;
  /** Its accessible names ("Show password"), which start with the visible word. */
  showName: string;
  hideName: string;
  /** Announced after a change ("Your password is visible"). */
  shown: string;
  hidden: string;
}

/**
 * A Show / Hide text pill on a password field's label row (redesign phase 7). The field stays an
 * Astryx TextInput, drawn by `children` with the type to use. Sending the form hides the password
 * again, so the browser never files it as ordinary text.
 */
export function PasswordReveal({
  labels,
  children,
}: {
  labels: PasswordRevealLabels;
  children: (type: 'password' | 'text') => ReactNode;
}) {
  const [isShown, setShown] = useState(false);
  const [wasToggled, setToggled] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const form = rootRef.current?.closest('form');
    const hide = () => setShown(false);
    form?.addEventListener('submit', hide);
    return () => form?.removeEventListener('submit', hide);
  }, []);

  return (
    <span ref={rootRef} className="relative block">
      {children(isShown ? 'text' : 'password')}
      <button
        type="button"
        aria-label={isShown ? labels.hideName : labels.showName}
        onClick={() => {
          setShown((shown) => !shown);
          setToggled(true);
        }}
        // The pill is small; the invisible inset makes the target 44 px tall.
        className="absolute end-0 -top-0.5 inline-flex h-6 items-center rounded-full border border-border px-2.5 text-[12px] font-medium text-primary transition-colors duration-150 before:absolute before:-inset-2.5 hover:bg-surface-2"
      >
        {isShown ? labels.hide : labels.show}
      </button>
      <span role="status" className="sr-only">
        {wasToggled ? (isShown ? labels.shown : labels.hidden) : ''}
      </span>
    </span>
  );
}
