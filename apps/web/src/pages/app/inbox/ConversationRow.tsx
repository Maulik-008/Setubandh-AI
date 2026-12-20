import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Item } from '@astryxdesign/core/Item';
import { canSendFreeform, type ChannelType, type ConversationListItem } from '@setubandh/shared';
import {
  CATEGORY_BADGE_VARIANT,
  CATEGORY_CLASSES,
  LineIcon,
  type CategoryHue,
} from '@setubandh/ui';
import { Camera, MessageCircle, MessagesSquare, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatActivity } from './format';

/** Each channel keeps one category hue across the app (WhatsApp is emerald, as in Settings). */
const CHANNEL_HUE: Record<ChannelType, CategoryHue> = {
  whatsapp: 'emerald',
  instagram: 'coral',
  messenger: 'blue',
};
const CHANNEL_ICON: Record<ChannelType, LucideIcon> = {
  whatsapp: MessageCircle,
  instagram: Camera,
  messenger: MessagesSquare,
};
/** Static class lists per channel: never built by concatenating a hue (Tailwind must see them). */
const CHANNEL_BADGE: Record<ChannelType, string> = {
  whatsapp: [
    'grid size-[18px] place-items-center rounded-full bg-background text-[11px]',
    CATEGORY_CLASSES.emerald.glyph,
  ].join(' '),
  instagram: [
    'grid size-[18px] place-items-center rounded-full bg-background text-[11px]',
    CATEGORY_CLASSES.coral.glyph,
  ].join(' '),
  messenger: [
    'grid size-[18px] place-items-center rounded-full bg-background text-[11px]',
    CATEGORY_CLASSES.blue.glyph,
  ].join(' '),
};

export const channelHue = (type: ChannelType) => CHANNEL_HUE[type];

interface Props {
  conversation: ConversationListItem;
  href: string;
  isSelected: boolean;
  now: Date;
}

/**
 * One inbox row (plan §4.4): avatar with channel badge, name, time, snippet (stronger when
 * unread), unread count and assignee. The whole row is one link; what the eye reads from colour
 * or position is also in its accessible text.
 */
export function ConversationRow({ conversation: c, href, isSelected, now }: Props) {
  const { t, i18n } = useTranslation();
  const unread = c.unreadCount > 0;
  const channelName = t(`inbox.channels.${c.channel.type}`);
  // M1-22: only open conversations need the warning; a resolved one is not waiting for a reply.
  const closed =
    c.status !== 'resolved' &&
    !canSendFreeform({ channelType: c.channel.type, windowExpiresAt: c.windowExpiresAt }, now);
  return (
    <Item
      href={href}
      isSelected={isSelected}
      align="first-line"
      density="balanced"
      startContent={
        <Avatar
          name={c.contact.name}
          size="md"
          tooltip={false}
          status={
            <span className={CHANNEL_BADGE[c.channel.type]} aria-hidden>
              <LineIcon icon={CHANNEL_ICON[c.channel.type]} />
            </span>
          }
        />
      }
      label={
        <span className={unread ? 'font-semibold text-primary' : 'font-medium text-primary'}>
          {c.contact.name}
        </span>
      }
      labelLines={1}
      description={
        <span className={unread ? 'font-medium text-primary' : 'text-secondary'}>
          <span className="sr-only">
            {channelName}, {c.channel.name}.{' '}
            {unread ? t('inbox.row.unread', { count: c.unreadCount }) : ''}{' '}
            {closed ? t('inbox.row.windowClosedSr') : ''}
          </span>
          {c.lastMessagePreview ?? t('inbox.row.noMessages')}
          {c.assignee ? (
            <span className="sr-only"> {t('inbox.row.assignedTo', { name: c.assignee.name })}</span>
          ) : null}
        </span>
      }
      descriptionLines={1}
      endContent={
        <span className="flex flex-col items-end gap-1.5">
          <time
            dateTime={c.lastActivityAt}
            className="font-mono text-[11px] text-secondary tabular-nums"
          >
            {formatActivity(c.lastActivityAt, now, i18n.language)}
          </time>
          <span className="flex items-center gap-1.5" aria-hidden>
            {closed ? (
              <Badge variant={CATEGORY_BADGE_VARIANT.coral} label={t('inbox.row.windowClosed')} />
            ) : null}
            {unread ? <Badge variant="info" label={String(c.unreadCount)} /> : null}
            {c.assignee ? <Avatar name={c.assignee.name} size="xsm" tooltip={false} /> : null}
          </span>
        </span>
      }
    />
  );
}
