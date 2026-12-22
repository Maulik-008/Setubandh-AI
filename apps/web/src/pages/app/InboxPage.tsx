import { PageHeader } from '@setubandh/ui';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useChannels } from '../../api/channels';
import { useConversation, useConversationCounts, useMarkRead } from '../../api/inbox';
import { usePageVisible } from '../../components/usePageVisible';
import { usePageTitle } from '../../components/usePageTitle';
import { ConversationList } from './inbox/ConversationList';
import { ContactPanel } from './inbox/contact/ContactPanel';
import { ConversationPane } from './inbox/ConversationPane';
import { InboxToolbar } from './inbox/InboxToolbar';
import { useInboxFilters } from './inbox/useInboxFilters';

const PANE = 'min-h-0 rounded-[24px] border border-border bg-body';
// The full height under the top bar (and, on a phone, the pill row), so the first conversation
// starts right below them (redesign phase 7).
const LIST_FRAME =
  'flex-col overflow-hidden h-[calc(100dvh-9.75rem)] min-h-96 lg:h-[calc(100dvh-6rem)]';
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

  const conversation = useConversation(conversationId).data;
  const { mutate: markRead } = useMarkRead();
  const counts = useConversationCounts(filters.channelId).data;
  const numbers = new Intl.NumberFormat(i18n.language);
  // Opening a conversation clears its unread count (M1-20 AC), and so does every message that
  // arrives while it is open in a visible tab: the reader has seen it. Behind another tab they
  // stay unread until the reader is back.
  const isVisible = usePageVisible();
  const unread = conversation?.unreadCount ?? 0;
  const lastActivityAt = conversation?.lastActivityAt;
  useEffect(() => {
    if (conversationId && isVisible && unread > 0) markRead(conversationId);
  }, [conversationId, isVisible, unread, lastActivityAt, markRead]);

  return (
    <>
      <PageHeader
        title={t('nav.inbox')}
        context={
          counts
            ? t('inbox.summary', {
                open: numbers.format(counts.all),
                unassigned: numbers.format(counts.unassigned),
              })
            : undefined
        }
      />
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
    </>
  );
}
