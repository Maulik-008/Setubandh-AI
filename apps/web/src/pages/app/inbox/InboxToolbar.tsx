import { Tab, TabList } from '@astryxdesign/core/TabList';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import {
  CONVERSATION_SEARCH_MAX,
  CONVERSATION_VIEWS,
  type ChannelResponse,
  type ConversationView,
} from '@setubandh/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConversationCounts, type InboxFilters } from '../../../api/inbox';

const SEARCH_DELAY_MS = 300;
const ALL_CHANNELS = 'all';
/** The conversation list is the panel the view tabs control. */
export const INBOX_LIST_ID = 'inbox-conversations';
const isView = (value: string): value is ConversationView =>
  (CONVERSATION_VIEWS as readonly string[]).includes(value);

interface Props {
  filters: InboxFilters;
  update: (next: Partial<InboxFilters>, options?: { replace?: boolean }) => void;
  channels: ChannelResponse[];
}

/** Search, the four views with their counts (FR-INBOX-02) and channel chips (FR-INBOX-03). */
export function InboxToolbar({ filters, update, channels }: Props) {
  const { t, i18n } = useTranslation();
  const counts = useConversationCounts(filters.channelId);

  // The field answers every key at once; the URL (and the request) follow once typing pauses.
  const [text, setText] = useState(filters.q ?? '');
  // The URL changed from outside (back button, a link): show its search. Adjusted while
  // rendering, not in an effect; our own debounced write matches already and changes nothing.
  const [urlQ, setUrlQ] = useState(filters.q);
  if (urlQ !== filters.q) {
    setUrlQ(filters.q);
    if (text.trim() !== (filters.q ?? '')) setText(filters.q ?? '');
  }
  useEffect(() => {
    const value = text.trim() || undefined;
    if (value === filters.q) return;
    const timer = setTimeout(() => update({ q: value }, { replace: true }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, filters.q, update]);

  // "4.2K" keeps the four views on one line in the list pane.
  const countFormat = new Intl.NumberFormat(i18n.language, { notation: 'compact' });

  return (
    <span className="flex flex-col gap-3 border-b border-border p-3">
      <TextInput
        type="search"
        label={t('inbox.search')}
        isLabelHidden
        placeholder={t('inbox.searchPlaceholder')}
        startIcon="search"
        hasClear
        value={text}
        onChange={(value) => setText(value.slice(0, CONVERSATION_SEARCH_MAX))}
        enterKeyHint="search"
        autoComplete="off"
      />
      <TabList
        role="tablist"
        aria-label={t('inbox.viewsLabel')}
        size="sm"
        value={filters.view}
        onChange={(value) => {
          if (isView(value)) update({ view: value });
        }}
      >
        {CONVERSATION_VIEWS.map((view) => {
          const count = counts.data?.[view];
          return (
            <Tab
              key={view}
              value={view}
              panelId={INBOX_LIST_ID}
              label={t(`inbox.views.${view}`)}
              endContent={
                count === undefined ? undefined : (
                  <span className="font-mono text-[11px] text-secondary tabular-nums">
                    <span className="sr-only">, </span>
                    {countFormat.format(count)}
                  </span>
                )
              }
            />
          );
        })}
      </TabList>
      {channels.length > 1 ? (
        <Selector
          label={t('inbox.channelFilter')}
          isLabelHidden
          size="sm"
          options={[
            { value: ALL_CHANNELS, label: t('inbox.allChannels') },
            ...channels.map((channel) => ({ value: channel.id, label: channel.name })),
          ]}
          value={filters.channelId ?? ALL_CHANNELS}
          onChange={(value) => {
            update({ channelId: !value || value === ALL_CHANNELS ? undefined : value });
          }}
        />
      ) : null}
    </span>
  );
}
