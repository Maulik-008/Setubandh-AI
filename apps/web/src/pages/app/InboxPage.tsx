import { Heading } from '@astryxdesign/core/Heading';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useChannels } from '../../api/channels';
import { useConversation, useConversationCounts, useMarkRead } from '../../api/inbox';
import { usePageTitle } from '../../components/usePageTitle';
import { ConversationList } from './inbox/ConversationList';
import { ContactPanel } from './inbox/contact/ContactPanel';
import { ConversationPane } from './inbox/ConversationPane';
import { InboxToolbar } from './inbox/InboxToolbar';
import { useInboxFilters } from './inbox/useInboxFilters';

const PANE = 'min-h-0 rounded-[24px] border border-border bg-body';
const LIST_FRAME = 'flex-col overflow-hidden h-[calc(100dvh-13rem)] min-h-96';
// Below `lg` the list and the conversation are separate screens (plan §4.4).
const LIST_PANE = [PANE, LIST_FRAME, 'flex'].join(' ');
const LIST_PANE_BEHIND = [PANE, LIST_FRAME, 'hidden lg:flex'].join(' ');
const THREAD_PANE = [PANE, LIST_FRAME, 'flex'].join(' ');
const THREAD_PANE_IDLE = [PANE, 'hidden items-center justify-center p-6 lg:flex'].join(' ');
// M1-27: from 2xl the contact panel is a third, 300 px column (plan §4.4); below it is a drawer.
const CONTACT_RAIL = [PANE, LIST_FRAME, 'hidden overflow-y-auto p-4 2xl:flex'].join(' ');
const GRID = 'grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[432px_minmax(0,1fr)]';
const GRID_WITH_CONTACT = [GRID, '2xl:grid-cols-[340px_minmax(0,1fr)_300px]'].join(' ');

/** Inbox (M1-20; plan §4.4, requirements FR-INBOX-01..05, 08). */
export function InboxPage() {
  const { t, i18n } = useTranslation();
  usePageTitle(t('nav.inbox'));
  const { conversationId } = useParams();
  const { filters, update, search } = useInboxFilters();
  const channels = useChannels();
  const connected = (channels.data?.channels ?? []).filter((c) => c.status !== 'disconnected');

  // Opening a conversation clears its unread count (M1-20 AC).
  const conversation = useConversation(conversationId).data;
  const { mutate: markRead } = useMarkRead();
  const counts = useConversationCounts(filters.channelId).data;
  const numbers = new Intl.NumberFormat(i18n.language);
  useEffect(() => {
    if (conversationId) markRead(conversationId);
  }, [conversationId, markRead]);

  return (
    <span className="flex flex-col gap-3">
      {/* One compact line: the title and what is waiting, so the list starts higher. */}
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Heading level={1}>{t('nav.inbox')}</Heading>
        {counts ? (
          <span className="font-mono text-[12px] text-secondary tabular-nums">
            {t('inbox.summary', {
              open: numbers.format(counts.all),
              unassigned: numbers.format(counts.unassigned),
            })}
          </span>
        ) : null}
      </span>
      <span className={conversationId ? GRID_WITH_CONTACT : GRID}>
        <section
          aria-label={t('inbox.listLabel')}
          className={conversationId ? LIST_PANE_BEHIND : LIST_PANE}
        >
          <InboxToolbar filters={filters} update={update} channels={connected} />
          <ConversationList
            filters={filters}
            selectedId={conversationId}
            search={search}
            hasChannels={channels.isPending || connected.length > 0}
          />
        </section>
        <section
          aria-label={t('inbox.pane.label')}
          className={conversationId ? THREAD_PANE : THREAD_PANE_IDLE}
        >
          <ConversationPane
            selectedId={conversationId}
            backHref={`/inbox${search ? `?${search}` : ''}`}
          />
        </section>
        {conversationId ? (
          <aside aria-label={t('inbox.contact.panel')} className={CONTACT_RAIL}>
            {conversation ? (
              <ContactPanel contactId={conversation.contact.id} conversationId={conversationId} />
            ) : null}
          </aside>
        ) : null}
      </span>
    </span>
  );
}
