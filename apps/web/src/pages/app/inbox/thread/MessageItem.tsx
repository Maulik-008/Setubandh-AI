import type { MessageStatus, ThreadMessage } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { Bot, ExternalLink, Check, CheckCheck, CircleAlert, Clock, Workflow } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageContent } from './MessageContent';

// Bubbles per requirements §13: the customer on bordered paper at the start; the team at the
// end, tinted by who sent it (ADR 0014: the team blue, automation teal), with a label naming them
// (FR-INBOX-10: never ambiguous).

const BUBBLE = 'max-w-[min(34rem,86%)] px-4 py-2.5 text-sm leading-relaxed';
// The customer on the surface ramp; the team on its hue tint (redesign: less outline noise).
const BUBBLE_IN = [BUBBLE, 'rounded-[18px] rounded-ss-[6px] bg-surface-2'].join(' ');
const BUBBLE_AGENT = [BUBBLE, 'rounded-[18px] rounded-se-[6px] bg-tint-blue'].join(' ');
const BUBBLE_AI = [BUBBLE, 'rounded-[18px] rounded-se-[6px] bg-tint-violet'].join(' ');
const BUBBLE_AUTOMATION = [BUBBLE, 'rounded-[18px] rounded-se-[6px] bg-tint-teal'].join(' ');
const BUBBLE_OUTSIDE = [BUBBLE, 'rounded-[18px] rounded-se-[6px] bg-tint-amber'].join(' ');
const LABEL = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px]';
const LABEL_AGENT = [LABEL, 'bg-chip-blue/15 text-chip-blue-ink'].join(' ');
const LABEL_AI = [LABEL, 'bg-chip-violet/15 text-chip-violet-ink'].join(' ');
const LABEL_AUTOMATION = [LABEL, 'bg-chip-teal/15 text-chip-teal-ink'].join(' ');
const LABEL_OUTSIDE = [LABEL, 'bg-chip-amber/15 text-chip-amber-ink'].join(' ');
const ROW_IN = 'flex flex-col items-start gap-1';
const ROW_OUT = 'flex flex-col items-end gap-1';
const META = 'flex items-center gap-1.5 font-mono text-[11px] text-secondary tabular-nums';
const ERROR = 'flex max-w-[min(34rem,86%)] items-start gap-1.5 text-xs text-chip-coral-ink';

const STATUS_ICON: Record<MessageStatus, LucideIcon> = {
  queued: Clock,
  sent: Check,
  delivered: CheckCheck,
  read: CheckCheck,
  failed: CircleAlert,
};
// The ticks turn to the read colour softly when the customer opens the message.
const TICKS = 'inline-flex transition-colors duration-300';
const STATUS_CLASS: Record<MessageStatus, string> = {
  queued: TICKS,
  sent: TICKS,
  delivered: TICKS,
  read: [TICKS, 'text-accent'].join(' '),
  failed: [TICKS, 'text-chip-coral-ink'].join(' '),
};

/** Delivery ticks with their meaning as text, so status is never carried by an icon alone. */
function StatusTicks({ status }: { status: MessageStatus }) {
  const { t } = useTranslation();
  return (
    <span className={STATUS_CLASS[status]}>
      <LineIcon icon={STATUS_ICON[status]} />
      <span className="sr-only">{t(`inbox.thread.status.${status}`)}</span>
    </span>
  );
}

const time = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

interface Props {
  message: ThreadMessage;
  contactName: string;
  /** Shown under a failed message (M1-21 adds Retry). */
  failedAction?: ReactNode;
}

export function MessageItem({ message, contactName, failedAction }: Props) {
  const { t, i18n } = useTranslation();
  const at = (
    <time dateTime={message.sentAt}>{time(message.sentAt, i18n.resolvedLanguage ?? 'en')}</time>
  );

  // System events (assignment, resolve: M1-23) sit in the middle as a quiet line.
  if (message.senderType === 'system') {
    return (
      <span className="flex justify-center">
        <span className="rounded-full bg-surface-2 px-3 py-1 font-mono text-[11px] text-secondary">
          <MessageContent message={message} /> · {at}
        </span>
      </span>
    );
  }

  if (message.direction === 'in') {
    return (
      <span className={ROW_IN}>
        <span className="sr-only">{t('inbox.thread.from', { name: contactName })}</span>
        <span className={BUBBLE_IN}>
          <MessageContent message={message} />
        </span>
        <span className={META}>{at}</span>
      </span>
    );
  }

  const label =
    message.senderType === 'ai' ? (
      <span className={LABEL_AI}>
        <LineIcon icon={Bot} />
        {t('inbox.thread.ai')}
      </span>
    ) : message.senderType === 'automation' ? (
      <span className={LABEL_AUTOMATION}>
        <LineIcon icon={Workflow} />
        {t('inbox.thread.automation')}
      </span>
    ) : message.senderType === 'outside' ? (
      // M1-25: typed in Meta Business Suite or the Instagram app, not here.
      <span className={LABEL_OUTSIDE}>
        <LineIcon icon={ExternalLink} />
        {t('inbox.thread.outside', { name: t('brand.name') })}
      </span>
    ) : (
      <span className={LABEL_AGENT}>{message.sender?.name ?? t('inbox.thread.team')}</span>
    );
  const bubble =
    message.senderType === 'ai'
      ? BUBBLE_AI
      : message.senderType === 'automation'
        ? BUBBLE_AUTOMATION
        : message.senderType === 'outside'
          ? BUBBLE_OUTSIDE
          : BUBBLE_AGENT;

  return (
    <span className={ROW_OUT}>
      {label}
      <span className={bubble}>
        <MessageContent message={message} />
      </span>
      <span className={META}>
        {at}
        {message.status ? <StatusTicks status={message.status} /> : null}
      </span>
      {message.error ? (
        <span className={ERROR} role="note">
          <span>
            {message.status === 'failed'
              ? t('inbox.thread.failed', { reason: message.error.text })
              : message.error.text}
          </span>
          {message.status === 'failed' ? failedAction : null}
        </span>
      ) : null}
    </span>
  );
}
