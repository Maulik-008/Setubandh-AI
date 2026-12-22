import { Button } from '@astryxdesign/core/Button';
import { useClipboard } from '@astryxdesign/core/hooks';
import { Check, Copy } from 'lucide-react';
import { LineIcon } from '../LineIcon';

/**
 * A copy action that answers where you clicked (redesign phase 7): the icon turns into a check and
 * the label says so for two seconds, and a screen reader hears `announce`. `onFail` runs when the
 * browser refuses the write, so the page can offer another way.
 */
export function CopyButton({
  text,
  label,
  copiedLabel,
  announce,
  variant = 'secondary',
  onFail,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  announce: string;
  variant?: 'primary' | 'secondary';
  onFail: () => void;
}) {
  const { copy, isCopied } = useClipboard({ announce });
  return (
    <Button
      variant={variant}
      label={isCopied ? copiedLabel : label}
      icon={
        <span key={isCopied ? 'copied' : 'copy'} className="inline-flex motion-safe:animate-pop-in">
          <LineIcon icon={isCopied ? Check : Copy} />
        </span>
      }
      onClick={() => {
        void copy(text).then((ok) => (ok ? undefined : onFail()));
      }}
    />
  );
}
