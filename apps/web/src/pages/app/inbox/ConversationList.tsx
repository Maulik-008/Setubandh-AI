import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { LineIcon } from '@setubandh/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Inbox, SearchX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../api/client';
import { useConversations, type InboxFilters } from '../../../api/inbox';
import { useArrivals } from '../../../components/useArrivals';
import { ConversationRow } from './ConversationRow';
import { INBOX_LIST_ID } from './InboxToolbar';

const ROW_ESTIMATE = 72;
/** Load the next page when the last rendered row is this close to the end. */
const PREFETCH_ROWS = 10;

interface Props {
  filters: InboxFilters;
  selectedId: string | undefined;
  /** The current query string, kept on row links so the list stays as it is. */
  search: string;
  hasChannels: boolean;
}

/**
 * The conversation list (FR-INBOX-01, plan §4.4): only the rows in view are in the DOM, so
 * 5,000 conversations scroll as smoothly as 50. Pages load as the end comes near.
 */
export function ConversationList({ filters, selectedId, search, hasChannels }: Props) {
  const { t } = useTranslation();
  const query = useConversations(filters);
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.data) ?? [], [query.data]);
  // A new conversation slides in at the top (redesign phase 7). Once shown it is a normal row, so
  // scrolling away and back does not replay it.
  const ids = useMemo(() => rows.map((c) => c.id), [rows]);
  const arrived = useArrivals(ids, 'start', `${JSON.stringify(filters)}:${query.isPending}`);
  const scrollRef = useRef<HTMLElement>(null);
  // TanStack Virtual's API cannot be memoised by the React compiler; it skips this component,
  // which re-renders on scroll anyway.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 8,
    getItemKey: (index) => rows[index]?.id ?? index,
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? -1;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;

  useEffect(() => {
    // After a failed page the reader decides when to try again; otherwise this would loop.
    if (
      hasNextPage &&
      !isFetchingNextPage &&
      !isFetchNextPageError &&
      lastIndex >= rows.length - PREFETCH_ROWS
    ) {
      void fetchNextPage();
    }
  }, [
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    lastIndex,
    rows.length,
  ]);

  // Relative times ("Mon") move on with the clock.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const suffix = search ? `?${search}` : '';

  if (query.isPending) {
    return (
      <span
        role="status"
        aria-busy="true"
        aria-label={t('inbox.loading')}
        className="flex flex-col gap-4 p-4"
      >
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} className="flex items-center gap-3">
            <Skeleton height={36} width={36} radius="rounded" index={index} />
            <span className="flex flex-1 flex-col gap-1.5">
              <Skeleton height={14} width="45%" index={index} />
              <Skeleton height={10} width="75%" index={index} />
            </span>
            <Skeleton height={10} width={36} index={index} />
          </span>
        ))}
      </span>
    );
  }

  // Only when there is nothing to show: a refetch that fails keeps the list on screen.
  if (query.isLoadingError) {
    return (
      <span className="block p-4">
        <Banner
          status="error"
          title={query.error instanceof ApiError ? query.error.message : t('inbox.loadFailed')}
          description={t('inbox.loadFailedLead')}
          endContent={
            <Button size="sm" label={t('routeError.retry')} onClick={() => void query.refetch()} />
          }
        />
      </span>
    );
  }

  if (rows.length === 0) {
    const searching = !!filters.q;
    return (
      <span className="block p-4">
        <EmptyState
          headingLevel={2}
          icon={<LineIcon icon={searching ? SearchX : Inbox} />}
          title={
            searching
              ? t('inbox.emptySearch.title')
              : hasChannels
                ? t(`inbox.emptyView.${filters.view}`)
                : t('inbox.empty.title')
          }
          description={
            searching
              ? t('inbox.emptySearch.description')
              : hasChannels
                ? t('inbox.empty.description')
                : t('inbox.empty.noChannels')
          }
          actions={
            !hasChannels && !searching ? (
              <Button href="/settings/channels" label={t('inbox.empty.channels')} />
            ) : undefined
          }
        />
      </span>
    );
  }

  return (
    <nav
      ref={scrollRef}
      id={INBOX_LIST_ID}
      aria-label={t('inbox.listLabel')}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
    >
      <ul className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {items.map((item) => {
          const conversation = rows[item.index]!;
          return (
            <li
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              aria-setsize={hasNextPage ? -1 : rows.length}
              aria-posinset={item.index + 1}
              className="absolute inset-x-0 top-0 px-2 py-0.5"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              <span
                className={
                  arrived.fresh.has(conversation.id) ? 'block motion-safe:animate-row-in' : 'block'
                }
                onAnimationEnd={arrived.clear}
              >
                <ConversationRow
                  conversation={conversation}
                  href={`/inbox/${conversation.id}${suffix}`}
                  isSelected={conversation.id === selectedId}
                  now={now}
                />
              </span>
            </li>
          );
        })}
      </ul>
      {isFetchNextPageError ? (
        <span className="flex flex-col items-center gap-2 p-4 text-center" role="alert">
          <span className="text-[13px] text-secondary">{t('inbox.moreFailed')}</span>
          <Button size="sm" label={t('routeError.retry')} onClick={() => void fetchNextPage()} />
        </span>
      ) : null}
      {isFetchingNextPage ? (
        <span className="flex justify-center py-3">
          <Spinner size="sm" aria-label={t('inbox.loadingMore')} />
        </span>
      ) : null}
    </nav>
  );
}
