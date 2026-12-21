import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Item } from '@astryxdesign/core/Item';
import {
  canSendFreeform,
  WINDOW_WARNING_MS,
  windowState,
  type ChannelType,
  type ConversationListItem,
} from '@setubandh/shared';
import {
  avatarName,
  CATEGORY_BADGE_VARIANT,
  CATEGORY_CLASSES,
  LineIcon,
  WindowRing,
  type CategoryHue,
} from '@setubandh/ui';
import { useTranslation } from 'react-i18next';
import { CHANNEL_HUE, CHANNEL_ICON } from '../../../channels/channelIcons';
import { windowRing } from '../../../channels/ChannelChip';
import { formatActivity } from './format';
import { windowSpan } from './thread/useWindow';

/** Static class lists per channel: never built by concatenating a hue (Tailwind must see them). */
export const CHANNEL_BADGE: Record<ChannelType, string> = {
  whatsapp: [
    'grid size-[18px] place-items-center rounded-full bg-body text-[11px]',
    CATEGORY_CLASSES.emerald.glyph,
  ].join(' '),
  instagram: [
    'grid size-[18px] place-items-center rounded-full bg-body text-[11px]',
    CATEGORY_CLASSES.coral.glyph,
  ].join(' '),
  messenger: [
    'grid size-[18px] place-items-center rounded-full bg-body text-[11px]',
    CATEGORY_CLASSES.blue.glyph,
  ].join(' '),
};

export const channelHue = (type: ChannelType): CategoryHue => CHANNEL_HUE[type];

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
  const subject = { channelType: c.channel.type, windowExpiresAt: c.windowExpiresAt };
  const closed = c.status !== 'resolved' && !canSendFreeform(subject, now);
  // Redesign: the avatar sits in the 24-hour ring; a resolved conversation is waiting on no one.
  const ring =
    c.status === 'resolved'
      ? { tone: 'none' as const, remaining: 0 }
      : windowRing(c.channel.type, c.windowExpiresAt, now);
  const msLeft = windowState(subject, now).msLeft;
  const soon =
    c.status !== 'resolved' && msLeft !== null && msLeft > 0 && msLeft < WINDOW_WARNING_MS;
  const soonLabel = soon
    ? t('inbox.window.left', {
        amount: t(`inbox.window.${windowSpan(msLeft).unit}`, { count: windowSpan(msLeft).count }),
      })
    : null;
  return (
    <Item
      href={href}
      isSelected={isSelected}
      align="first-line"
      density="balanced"
      startContent={
        <WindowRing
          tone={ring.tone}
          remaining={ring.remaining}
          hue={CHANNEL_HUE[c.channel.type]}
          size={44}
        >
          <Avatar
            name={avatarName(c.contact.name)}
            alt={c.contact.name}
            size="md"
            tooltip={false}
            status={
              <span className={CHANNEL_BADGE[c.channel.type]} aria-hidden>
                <LineIcon icon={CHANNEL_ICON[c.channel.type]} />
              </span>
            }
          />
        </WindowRing>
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
            {soonLabel ? `${soonLabel}.` : ''}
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
            {soonLabel ? (
              <span className="font-mono text-[11px] text-chip-amber-ink tabular-nums">
                {soonLabel}
              </span>
            ) : null}
            {unread ? <Badge variant="info" label={String(c.unreadCount)} /> : null}
            {c.assignee ? <Avatar name={c.assignee.name} size="xsm" tooltip={false} /> : null}
          </span>
        </span>
      }
    />
  );
}
