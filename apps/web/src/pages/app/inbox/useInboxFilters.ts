import { CONVERSATION_VIEWS, type ConversationView } from '@setubandh/shared';
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type { InboxFilters } from '../../../api/inbox';

const isView = (value: string | null): value is ConversationView =>
  (CONVERSATION_VIEWS as readonly (string | null)[]).includes(value);

/**
 * The inbox filters live in the URL (FR-INBOX-03): `?view=mine&channel=<id>&q=kurta`. A link,
 * a reload or the back button brings the same list back. The default view is left out.
 */
export function useInboxFilters() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view');
  const channelId = params.get('channel') ?? undefined;
  const q = params.get('q') ?? undefined;
  const filters = useMemo<InboxFilters>(
    () => ({ view: isView(view) ? view : 'all', channelId, q: q?.trim() || undefined }),
    [view, channelId, q],
  );

  const update = useCallback(
    (next: Partial<InboxFilters>, options: { replace?: boolean } = {}) => {
      setParams(
        (current) => {
          const merged = new URLSearchParams(current);
          const set = (key: string, value: string | undefined) =>
            value ? merged.set(key, value) : merged.delete(key);
          if ('view' in next) set('view', next.view === 'all' ? undefined : next.view);
          if ('channelId' in next) set('channel', next.channelId);
          if ('q' in next) set('q', next.q);
          return merged;
        },
        { replace: options.replace },
      );
    },
    [setParams],
  );

  return { filters, update, search: params.toString() };
}
