import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import type { ChannelType, Note, ThreadMessage } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { RotateCcw } from 'lucide-react';
import { Fragment, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { useNotes, useRetryMessage, useThread } from '../../../../api/inbox';
import { ChannelChip } from '../../../../channels/ChannelChip';
import { useArrivals } from '../../../../components/useArrivals';
import { useCan } from '../../../../workspace/WorkspaceProvider';
import { MessageItem } from './MessageItem';
import { NoteItem } from './NoteItem';

type Entry =
  | { kind: 'message'; id: string; at: string; message: ThreadMessage }
  | { kind: 'note'; id: string; at: string; note: Note };

/** Within this many pixels of the end counts as "reading the latest". */
const NEAR_END = 120;

const dayKey = (iso: string) => new Date(iso).toDateString();

function dayLabel(iso: string, now: Date, locale: string, t: (key: string) => string) {
  const day = new Date(iso);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round(
    (today.getTime() - new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()) /
      86_400_000,
  );
  if (diff === 0) return t('inbox.thread.today');
  if (diff === 1) return t('inbox.thread.yesterday');
  return new Intl.DateTimeFormat(locale, {
    weekday: diff < 7 ? 'long' : undefined,
    day: 'numeric',
    month: 'long',
    year: day.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  }).format(day);
}

interface Props {
  conversationId: string;
  contactName: string;
  /** Null until the header has loaded; the start marker waits for it. */
  channelType: ChannelType | null;
}

/**
 * The thread (FR-INBOX-10..12), oldest at the top. It opens at the latest message and follows new
 * ones while the reader is at the end; earlier pages load on request, keeping the reader's place.
 */
export function Thread({ conversationId, contactName, channelType }: Props) {
  const { t, i18n } = useTranslation();
  const query = useThread(conversationId);
  const canReply = useCan('inbox.reply');
  const notesQuery = useNotes(conversationId);
  const messages = useMemo<ThreadMessage[]>(
    () => (query.data?.pages.flatMap((p) => p.data) ?? []).slice().reverse(),
    [query.data],
  );
  // Messages and notes on one timeline. While earlier messages are not loaded, notes older than
  // the oldest loaded message wait for them, so nothing shows out of place.
  const entries = useMemo<Entry[]>(() => {
    const oldest = query.hasNextPage ? messages[0]?.sentAt : undefined;
    const notes = (notesQuery.data?.data ?? []).filter((n) => !oldest || n.createdAt >= oldest);
    return [
      ...messages.map((m): Entry => ({ kind: 'message', id: m.id, at: m.sentAt, message: m })),
      ...notes.map((n): Entry => ({ kind: 'note', id: n.id, at: n.createdAt, note: n })),
    ].sort((a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? -1 : 1));
  }, [messages, notesQuery.data, query.hasNextPage]);
  const ids = useMemo(() => entries.map((e) => e.id), [entries]);
  // A message or note that arrives while the thread is open pops in; what was there does not.
  const { fresh } = useArrivals(
    ids,
    'end',
    query.isPending || notesQuery.isPending ? 'loading' : 'ready',
  );
  const scrollRef = useRef<HTMLElement>(null);
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const lastId = useRef<string | undefined>(undefined);
  const restore = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (restore.current !== null) {
      // An earlier page went in above: keep the same messages in view.
      el.scrollTop = el.scrollHeight - restore.current;
      restore.current = null;
      return;
    }
    const last = entries.at(-1);
    const newest = last ? { id: last.id } : undefined;
    // Follow new messages at the end; a reply or note just added always comes into view.
    const ownReply =
      last?.kind === 'note' ||
      (last?.kind === 'message' &&
        last.message.direction === 'out' &&
        last.message.status === 'queued');
    if (newest?.id !== lastId.current && (atEnd.current || ownReply))
      el.scrollTop = el.scrollHeight;
    lastId.current = newest?.id;
  }, [entries]);

  // When the pane changes size (the composer appears or grows), stay at the end if reading there.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [query.isPending, query.isLoadingError]);

  const loadEarlier = () => {
    const el = scrollRef.current;
    if (el) restore.current = el.scrollHeight - el.scrollTop;
    void query.fetchNextPage();
  };

  if (query.isPending) {
    return (
      <span
        role="status"
        aria-label={t('inbox.thread.loading')}
        className="flex flex-1 flex-col gap-4 p-6"
      >
        {[60, 40, 70, 50].map((width, index) => (
          <span key={index} className={index % 2 ? 'flex justify-end' : 'flex'}>
            <Skeleton height={44} width={`${width}%`} radius={4} index={index} />
          </span>
        ))}
      </span>
    );
  }

  // Only when there is nothing to show: a refetch that fails keeps the messages on screen.
  if (query.isLoadingError) {
    return (
      <span className="block p-6">
        <Banner
          status="error"
          title={
            query.error instanceof ApiError ? query.error.message : t('inbox.thread.loadFailed')
          }
          description={t('inbox.loadFailedLead')}
          endContent={
            <Button size="sm" label={t('routeError.retry')} onClick={() => void query.refetch()} />
          }
        />
      </span>
    );
  }

  const now = new Date();
  const locale = i18n.resolvedLanguage ?? 'en';

  return (
    <section
      ref={scrollRef}
      aria-label={t('inbox.thread.label')}
      onScroll={(event) => {
        // Only scrolling up leaves the end. Content that grows, or a pane that shrinks, after we
        // scrolled to the end keeps us there (their scroll events can arrive late).
        const el = event.currentTarget;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) atEnd.current = true;
        else if (el.scrollTop < lastTop.current) atEnd.current = false;
        lastTop.current = el.scrollTop;
      }}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6"
    >
      {/* A short conversation sits at the bottom, by the composer, like any chat. */}
      <span className="flex min-h-full flex-col justify-end">
        {query.hasNextPage ? (
          <span className="flex flex-col items-center gap-2 pb-4">
            {query.isFetchNextPageError ? (
              <span role="alert" className="text-[13px] text-secondary">
                {t('inbox.thread.earlierFailed')}
              </span>
            ) : null}
            <Button
              size="sm"
              label={t('inbox.thread.earlier')}
              isLoading={query.isFetchingNextPage}
              onClick={loadEarlier}
            />
          </span>
        ) : null}
        {!query.hasNextPage && entries.length > 0 && channelType ? (
          <span
            className="flex flex-col items-center gap-2 px-4 pt-6 pb-5 text-center"
            data-testid="thread-start"
          >
            <ChannelChip type={channelType} size="lg" />
            <span className="text-[13px] text-balance text-secondary">
              {t('inbox.thread.start', {
                name: contactName,
                channel: t(`inbox.channels.${channelType}`),
              })}
            </span>
          </span>
        ) : null}
        {entries.length === 0 ? (
          <span className="flex justify-center py-10 text-sm text-secondary">
            {t('inbox.thread.empty')}
          </span>
        ) : null}
        <span
          role="log"
          aria-live="polite"
          aria-label={t('inbox.thread.logLabel')}
          className="block"
        >
          <ol className="flex flex-col gap-3">
            {entries.map((entry, index) => {
              const newDay = index === 0 || dayKey(entry.at) !== dayKey(entries[index - 1]!.at);
              return (
                <Fragment key={entry.id}>
                  {newDay ? (
                    <li className="flex justify-center py-1">
                      <span className="rounded-full bg-surface-1 px-3 py-0.5 font-mono text-[11px] text-secondary">
                        {dayLabel(entry.at, now, locale, t)}
                      </span>
                    </li>
                  ) : null}
                  <li className={fresh.has(entry.id) ? 'motion-safe:animate-pop-in' : undefined}>
                    {entry.kind === 'note' ? (
                      <NoteItem note={entry.note} />
                    ) : (
                      <MessageItem
                        message={entry.message}
                        contactName={contactName}
                        failedAction={
                          canReply &&
                          entry.message.direction === 'out' &&
                          entry.message.status === 'failed' ? (
                            <RetryButton
                              conversationId={conversationId}
                              messageId={entry.message.id}
                            />
                          ) : undefined
                        }
                      />
                    )}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        </span>
      </span>
    </section>
  );
}

/** Sends a failed reply again (FR-INBOX-12). */
function RetryButton({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const { t } = useTranslation();
  const retry = useRetryMessage(conversationId);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        label={t('inbox.thread.retry')}
        icon={<LineIcon icon={RotateCcw} />}
        isLoading={retry.isPending}
        onClick={() => retry.mutate(messageId)}
      />
      {retry.isError ? (
        <span role="alert">
          {t('inbox.thread.retryFailed', {
            reason:
              retry.error instanceof ApiError ? retry.error.message : t('inbox.thread.loadFailed'),
          })}
        </span>
      ) : null}
    </span>
  );
}
