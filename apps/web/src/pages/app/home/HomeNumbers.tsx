import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { HomeMetrics } from '@setubandh/shared';
import { CountUp, StatTile } from '@setubandh/ui';
import { MessageCirclePlus, MessagesSquare, Timer, UserRoundX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from './duration';

/**
 * Today's four numbers (M1-28, plan §4.3) from the worker's 5-minute rollup, with the time they
 * were computed. Before the first rollup: a line that says when they appear.
 *
 * Redesign: three tile families, never a wall of equal cards. Open conversations is the featured
 * tile (amber: needs a reply); unassigned is secondary (violet: ownership); the rest are minimal.
 */
export function HomeNumbers({ metrics }: { metrics: HomeMetrics | null }) {
  const { t, i18n } = useTranslation();
  const time = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', minute: '2-digit' }).format(
      new Date(iso),
    );
  const count = new Intl.NumberFormat(i18n.language);
  // Counts up once, the first time Home shows it (redesign phase 7).
  const value = (id: string, n: number | undefined) =>
    n === undefined ? '–' : <CountUp id={`home.${id}`} value={n} format={(v) => count.format(v)} />;
  return (
    <section aria-labelledby="home-today">
      <Stack gap={3}>
        <Stack direction="horizontal" gap={3} align="center" wrap="wrap">
          <Heading level={2} id="home-today">
            {t('home.today.title')}
          </Heading>
          <Text size="sm" color="secondary">
            {metrics
              ? t('home.today.updated', { time: time(metrics.computedAt) })
              : t('home.today.pending')}
          </Text>
        </Stack>
        <ul className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
          <li className="col-span-2 xl:col-span-1">
            <StatTile
              variant="featured"
              hue="amber"
              icon={MessagesSquare}
              label={t('home.today.open')}
              value={value('open', metrics?.openCount)}
              hint={t('home.today.openNote')}
            />
          </li>
          <li className="col-span-2 sm:col-span-1">
            <StatTile
              hue="violet"
              icon={UserRoundX}
              label={t('home.today.unassigned')}
              value={value('unassigned', metrics?.unassignedCount)}
              hint={t('home.today.unassignedNote')}
            />
          </li>
          <li>
            <StatTile
              variant="minimal"
              hue="blue"
              icon={MessageCirclePlus}
              label={t('home.today.newToday')}
              value={value('newToday', metrics?.newToday)}
              hint={t('home.today.newTodayNote')}
            />
          </li>
          <li>
            <StatTile
              variant="minimal"
              hue="teal"
              icon={Timer}
              label={t('home.today.median')}
              value={
                metrics
                  ? metrics.medianFirstReplySeconds === null
                    ? t('home.today.noReplies')
                    : formatDuration(metrics.medianFirstReplySeconds, t)
                  : '–'
              }
              hint={
                metrics && metrics.medianFirstReplySeconds !== null
                  ? t('home.today.medianNote', { count: metrics.firstReplySample })
                  : t('home.today.medianEmptyNote')
              }
            />
          </li>
        </ul>
      </Stack>
    </section>
  );
}
