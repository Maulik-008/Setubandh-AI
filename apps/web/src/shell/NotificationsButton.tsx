import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Popover } from '@astryxdesign/core/Popover';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { NotificationItem, NotificationType } from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon, type CategoryHue } from '@setubandh/ui';
import type { TFunction } from 'i18next';
import {
  AtSign,
  Bell,
  BellOff,
  MessageSquare,
  MessageSquarePlus,
  TriangleAlert,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  useMarkNotificationsRead,
  useNotificationPreferences,
  useNotifications,
} from '../api/notifications';

/** One hue and icon per event, so the list scans by kind (Paper & Pastel category coding). */
const KIND: Readonly<Record<NotificationType, { hue: CategoryHue; icon: LucideIcon }>> = {
  new_conversation: { hue: 'emerald', icon: MessageSquarePlus },
  assigned_message: { hue: 'teal', icon: MessageSquare },
  assigned: { hue: 'blue', icon: UserCheck },
  mention: { hue: 'violet', icon: AtSign },
  channel_needs_attention: { hue: 'coral', icon: TriangleAlert },
};

const chipClass = (hue: CategoryHue) =>
  [
    'flex size-8 shrink-0 items-center justify-center rounded-full',
    CATEGORY_CLASSES[hue].chip,
    CATEGORY_CLASSES[hue].glyph,
  ].join(' ');

const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

/** What happened, in words (never colour alone). */
export function notificationText(n: NotificationItem, t: TFunction): string {
  const contact = n.data.contactName?.trim() || t('notifications.aCustomer');
  const channel = n.data.channelType
    ? (CHANNEL_NAMES[n.data.channelType] ?? n.data.channelType)
    : '';
  switch (n.type) {
    case 'new_conversation':
      return channel
        ? t('notifications.text.newConversationOn', { contact, channel })
        : t('notifications.text.newConversation', { contact });
    case 'assigned_message':
      return t('notifications.text.assignedMessage', { contact });
    case 'assigned':
      return t('notifications.text.assigned', {
        actor: n.data.actorName ?? t('notifications.aTeammate'),
        contact,
      });
    case 'mention':
      return t('notifications.text.mention', {
        author: n.data.authorName ?? t('notifications.aTeammate'),
      });
    case 'channel_needs_attention':
      return t('notifications.text.channel', {
        channel: n.data.channelName ?? t('notifications.aChannel'),
      });
  }
}

/** "just now", "5 minutes ago", "yesterday" in the reader's language. */
function ago(iso: string, now: number, locale: string): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(seconds);
  if (abs < 60) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(seconds / 3600), 'hour');
  return rtf.format(Math.round(seconds / 86_400), 'day');
}

/**
 * The bell (M1-29, FR-NOT-01): unread count, the latest notifications with links, mark read.
 * New ones arrive through the realtime `notification.created` event.
 */
export function NotificationsButton() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  // "5 minutes ago" is measured from when the list was opened.
  const [now, setNow] = useState(() => Date.now());
  const list = useNotifications();
  // Loaded with the bell so the sound knows each event's switch (RealtimeProvider).
  useNotificationPreferences();
  const markRead = useMarkNotificationsRead();
  const unread = list.data?.unreadCount ?? 0;

  const open = (n: NotificationItem) => {
    if (!n.readAt) markRead.mutate({ ids: [n.id] });
    setIsOpen(false);
    if (n.type === 'channel_needs_attention') void navigate('/settings/channels');
    else if (n.data.conversationId) void navigate(`/inbox/${n.data.conversationId}`);
  };

  let body;
  if (list.isPending) {
    body = <Skeleton height={120} />;
  } else if (list.isLoadingError) {
    body = (
      <Banner
        status="error"
        title={t('notifications.loadFailed')}
        endContent={<Button label={t('routeError.retry')} onClick={() => void list.refetch()} />}
      />
    );
  } else if (list.data.items.length === 0) {
    body = (
      <EmptyState
        isCompact
        headingLevel={3}
        icon={<LineIcon icon={BellOff} />}
        title={t('shell.noNotifications')}
        description={t('shell.noNotificationsLead')}
      />
    );
  } else {
    body = (
      <List density="compact" edge="flush">
        {list.data.items.map((n) => {
          const kind = KIND[n.type];
          const when = ago(n.createdAt, now, i18n.language);
          return (
            <ListItem
              key={n.id}
              itemKey={n.id}
              align="first-line"
              // A node, not a string, so long text wraps instead of being cut off.
              label={<Text>{notificationText(n, t)}</Text>}
              description={n.readAt ? when : t('notifications.unreadWhen', { when })}
              startContent={
                <span className={chipClass(kind.hue)}>
                  <LineIcon icon={kind.icon} />
                </span>
              }
              onClick={() => open(n)}
            />
          );
        })}
      </List>
    );
  }

  // Astryx drops endContent on an icon-only button, so the count sits on the bell instead. The
  // button's label already says it, so the overlay is hidden from screen readers.
  return (
    <span className="relative inline-flex">
      <Popover
        label={t('shell.notifications')}
        alignment="end"
        width={360}
        isOpen={isOpen}
        onOpenChange={(next) => {
          if (next) setNow(Date.now());
          setIsOpen(next);
        }}
        content={
          <Stack gap={3}>
            <Stack direction="horizontal" justify="between" align="center" gap={2}>
              <Heading level={2} accessibilityLevel={2}>
                {t('shell.notifications')}
              </Heading>
              {unread > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  label={t('notifications.markAllRead')}
                  isLoading={markRead.isPending}
                  onClick={() => markRead.mutate({ all: true })}
                />
              ) : null}
            </Stack>
            {body}
          </Stack>
        }
      >
        <Button
          variant="ghost"
          isIconOnly
          label={
            unread > 0 ? t('notifications.bellUnread', { count: unread }) : t('shell.notifications')
          }
          icon={<LineIcon icon={Bell} />}
        />
      </Popover>
      {unread > 0 ? (
        <span aria-hidden className="pointer-events-none absolute -end-1 -top-1">
          <Badge variant="info" label={unread > 99 ? '99+' : String(unread)} />
        </span>
      ) : null}
    </span>
  );
}
