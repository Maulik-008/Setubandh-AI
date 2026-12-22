import { Tab, TabList } from '@astryxdesign/core/TabList';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  CONVERSATION_SEARCH_MAX,
  CONVERSATION_VIEWS,
  type ChannelResponse,
  type ConversationView,
} from '@setubandh/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConversationCounts, type InboxFilters } from '../../../api/inbox';
import { ChannelChip } from '../../../channels/ChannelChip';

const SEARCH_DELAY_MS = 300;
const ALL_CHANNELS = 'all';
// Channel pills: native radios (arrow keys move between them), each a label styled as a pill.
const PILL =
  'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border py-1 ps-1.5 pe-3 text-[13px] transition-[background-color,border-color] duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--color-accent)]';
const PILL_OFF = [PILL, 'border-border text-secondary hover:bg-surface-2'].join(' ');
const PILL_ON = [PILL, 'border-transparent bg-surface-3 font-medium text-primary'].join(' ');
const PILL_ALL_OFF = [PILL_OFF, 'ps-3'].join(' ');
const PILL_ALL_ON = [PILL_ON, 'ps-3'].join(' ');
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
        <fieldset className="-mx-3 min-w-0 overflow-x-auto px-3">
          <legend className="sr-only">{t('inbox.channelFilter')}</legend>
          <span className="flex gap-1.5">
            {[{ id: ALL_CHANNELS, type: null, name: t('inbox.allChannels') }, ...channels].map(
              (channel) => {
                const value = channel.id === ALL_CHANNELS ? undefined : channel.id;
                const isOn = filters.channelId === value;
                return (
                  <label
                    key={channel.id}
                    className={
                      channel.type ? (isOn ? PILL_ON : PILL_OFF) : isOn ? PILL_ALL_ON : PILL_ALL_OFF
                    }
                  >
                    <input
                      type="radio"
                      name="inbox-channel"
                      className="sr-only"
                      checked={isOn}
                      // The kind too: two channels of one business often share a name.
                      aria-label={
                        channel.type
                          ? `${channel.name}, ${t(`inbox.channels.${channel.type}`)}`
                          : undefined
                      }
                      onChange={() => update({ channelId: value })}
                    />
                    {channel.type ? <ChannelChip type={channel.type} size="sm" /> : null}
                    <span className="whitespace-nowrap">{channel.name}</span>
                  </label>
                );
              },
            )}
          </span>
        </fieldset>
      ) : null}
    </span>
  );
}
