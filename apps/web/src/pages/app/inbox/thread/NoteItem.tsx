import type { Note } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { NotebookPen } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

// A private note (FR-INBOX-16; requirements §13): a tint-amber card labelled "Note", across the
// thread rather than on the customer's or the team's side, so it never reads as a message sent.

const CARD =
  'mx-auto flex w-full max-w-[min(40rem,94%)] flex-col gap-1.5 rounded-[18px] bg-tint-amber px-4 py-3 text-sm leading-relaxed';
const LABEL =
  'inline-flex items-center gap-1 rounded-full bg-on-tint px-2 py-0.5 font-mono text-[11px] text-chip-amber-ink';
const META =
  'flex flex-wrap items-center gap-2 font-mono text-[11px] text-foreground/70 tabular-nums';

const time = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/** The body with each "@Name" of a mentioned teammate set in medium weight. */
function withMentions(body: string, names: string[]): ReactNode {
  const tags = [...new Set(names)].filter(Boolean).map((name) => `@${name}`);
  if (tags.length === 0) return body;
  const escaped = tags
    .sort((a, b) => b.length - a.length)
    .map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = body.split(new RegExp(`(${escaped.join('|')})`, 'g'));
  return parts.map((part, index) =>
    tags.includes(part) ? (
      <strong key={index} className="font-medium">
        {part}
      </strong>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function NoteItem({ note }: { note: Note }) {
  const { t, i18n } = useTranslation();
  return (
    <span
      className={CARD}
      aria-label={t('inbox.notes.label', { name: note.author.name })}
      role="article"
    >
      <span className={META}>
        <span className={LABEL}>
          <LineIcon icon={NotebookPen} />
          {t('inbox.notes.badge')}
        </span>
        <span>{note.author.name}</span>
        <time dateTime={note.createdAt}>{time(note.createdAt, i18n.resolvedLanguage ?? 'en')}</time>
      </span>
      <span className="whitespace-pre-wrap break-words text-primary">
        {withMentions(
          note.body,
          note.mentions.map((m) => m.name),
        )}
      </span>
    </span>
  );
}
