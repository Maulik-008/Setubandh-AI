import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Item } from '@astryxdesign/core/Item';
import { Link } from '@astryxdesign/core/Link';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import {
  HOME_WAIT_LATE_MINUTES,
  HOME_WAIT_WARN_MINUTES,
  type HomeSummary,
} from '@setubandh/shared';
import { avatarName, CATEGORY_BADGE_VARIANT, LineIcon, WindowRing } from '@setubandh/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { windowRing } from '../../../channels/ChannelChip';
import { CHANNEL_HUE, CHANNEL_ICON } from '../../../channels/channelIcons';
import { CHANNEL_BADGE } from '../inbox/ConversationRow';
import { windowNote } from '../inbox/windowNote';
import { formatDuration } from './duration';

/** The wait pill's colour by age: neutral, then amber from 15 minutes, coral from 60. */
export function waitVariant(minutes: number) {
  if (minutes >= HOME_WAIT_LATE_MINUTES) return CATEGORY_BADGE_VARIANT.coral;
  if (minutes >= HOME_WAIT_WARN_MINUTES) return CATEGORY_BADGE_VARIANT.amber;
  return 'neutral' as const;
}

/** A clock for the pills, ticking every 30 seconds. */
function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * Customers waiting for a reply (M1-28, plan §4.3), oldest first. The pill's text says how long;
 * its colour only repeats it. The ring around the customer is the reply window (redesign phase 7),
 * said in words when it is nearly over or closed.
 */
export function WaitingList({ waiting }: { waiting: HomeSummary['waiting'] }) {
  const { t } = useTranslation();
  const now = useNow();
  return (
    <section aria-labelledby="home-waiting">
      <Stack gap={3}>
        <Stack direction="horizontal" gap={3} align="center" wrap="wrap">
          <Heading level={2} id="home-waiting">
            {t('home.waiting.title')}
          </Heading>
          {waiting.total > 0 ? (
            <Text size="sm" color="secondary">
              {t('home.waiting.count', { count: waiting.total })}
            </Text>
          ) : null}
        </Stack>
        <Card padding={2}>
          {waiting.items.length === 0 ? (
            <Text as="p" color="secondary">
              <span className="block p-3">{t('home.waiting.empty')}</span>
            </Text>
          ) : (
            <ul className="flex flex-col">
              {waiting.items.map((w, index) => {
                const seconds = Math.max(
                  0,
                  Math.floor((now.getTime() - new Date(w.waitingSince).getTime()) / 1000),
                );
                const wait = formatDuration(seconds, t);
                const note = windowNote(w, now, t);
                return (
                  <li key={w.conversationId}>
                    <Item
                      href={`/inbox/${w.conversationId}`}
                      align="first-line"
                      density="balanced"
                      startContent={
                        <span className="flex items-center gap-3">
                          {/* Oldest first: the rank says who to answer next. */}
                          <span
                            className="w-5 text-end font-mono text-[11px] text-secondary tabular-nums"
                            aria-hidden
                          >
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <WindowRing
                            {...windowRing(w.channelType, w.windowExpiresAt, now)}
                            hue={CHANNEL_HUE[w.channelType]}
                            size={44}
                          >
                            <Avatar
                              name={avatarName(w.contactName)}
                              alt={w.contactName}
                              size="md"
                              tooltip={false}
                              status={
                                <span className={CHANNEL_BADGE[w.channelType]} aria-hidden>
                                  <LineIcon icon={CHANNEL_ICON[w.channelType]} />
                                </span>
                              }
                            />
                          </WindowRing>
                        </span>
                      }
                      label={<span className="font-medium text-primary">{w.contactName}</span>}
                      labelLines={1}
                      description={
                        <span className="text-secondary">
                          <span className="sr-only">
                            {t(`inbox.channels.${w.channelType}`)}.{' '}
                            {t('home.waiting.waitingFor', { wait })}.{' '}
                            {note.closed ? t('inbox.row.windowClosedSr') : ''}
                            {note.soon ? `${note.soon}.` : ''}{' '}
                          </span>
                          {w.preview ?? t('inbox.row.noMessages')}
                        </span>
                      }
                      descriptionLines={1}
                      endContent={
                        <span className="flex flex-col items-end gap-1" aria-hidden>
                          <Badge variant={waitVariant(seconds / 60)} label={wait} />
                          {note.closed ? (
                            <span className="font-mono text-[11px] text-secondary">
                              {t('inbox.row.windowClosed')}
                            </span>
                          ) : note.soon ? (
                            <span className="font-mono text-[11px] text-chip-amber-ink tabular-nums">
                              {note.soon}
                            </span>
                          ) : null}
                        </span>
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        {waiting.total > waiting.items.length ? (
          <Link href="/inbox">{t('home.waiting.showAll', { count: waiting.total })}</Link>
        ) : null}
      </Stack>
    </section>
  );
}
