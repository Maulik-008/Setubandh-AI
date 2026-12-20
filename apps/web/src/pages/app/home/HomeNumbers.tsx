import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { HomeMetrics } from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon } from '@setubandh/ui';
import {
  MessageCirclePlus,
  MessagesSquare,
  Timer,
  UserRoundX,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from './duration';

const CHIP = 'inline-flex size-10 shrink-0 items-center justify-center rounded-full text-lg';
/** One hue per tile, cycled, never built by concatenation. */
const TILE_CHIP = {
  open: [CHIP, CATEGORY_CLASSES.blue.chip, CATEGORY_CLASSES.blue.glyph].join(' '),
  unassigned: [CHIP, CATEGORY_CLASSES.amber.chip, CATEGORY_CLASSES.amber.glyph].join(' '),
  newToday: [CHIP, CATEGORY_CLASSES.emerald.chip, CATEGORY_CLASSES.emerald.glyph].join(' '),
  median: [CHIP, CATEGORY_CLASSES.violet.chip, CATEGORY_CLASSES.violet.glyph].join(' '),
} as const;

/**
 * Today's four numbers (M1-28, plan §4.3) from the worker's 5-minute rollup, with the time they
 * were computed. Before the first rollup: a line that says when they appear.
 */
export function HomeNumbers({ metrics }: { metrics: HomeMetrics | null }) {
  const { t, i18n } = useTranslation();
  const time = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', minute: '2-digit' }).format(
      new Date(iso),
    );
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
        <ul className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <Tile
            chip={TILE_CHIP.open}
            icon={MessagesSquare}
            label={t('home.today.open')}
            value={metrics?.openCount}
            note={t('home.today.openNote')}
          />
          <Tile
            chip={TILE_CHIP.unassigned}
            icon={UserRoundX}
            label={t('home.today.unassigned')}
            value={metrics?.unassignedCount}
            note={t('home.today.unassignedNote')}
          />
          <Tile
            chip={TILE_CHIP.newToday}
            icon={MessageCirclePlus}
            label={t('home.today.newToday')}
            value={metrics?.newToday}
            note={t('home.today.newTodayNote')}
          />
          <Tile
            chip={TILE_CHIP.median}
            icon={Timer}
            label={t('home.today.median')}
            value={
              metrics
                ? metrics.medianFirstReplySeconds === null
                  ? t('home.today.noReplies')
                  : formatDuration(metrics.medianFirstReplySeconds, t)
                : undefined
            }
            note={
              metrics && metrics.medianFirstReplySeconds !== null
                ? t('home.today.medianNote', { count: metrics.firstReplySample })
                : t('home.today.medianEmptyNote')
            }
          />
        </ul>
      </Stack>
    </section>
  );
}

function Tile({
  chip,
  icon,
  label,
  value,
  note,
}: {
  chip: string;
  icon: LucideIcon;
  label: string;
  value: ReactNode | undefined;
  note: string;
}) {
  return (
    <li>
      <Card padding={4}>
        <Stack gap={3}>
          <span className={chip}>
            <LineIcon icon={icon} />
          </span>
          <Stack gap={1}>
            <Text size="sm" color="secondary">
              {label}
            </Text>
            <Text size="2xl" weight="semibold" hasTabularNumbers>
              {value ?? '–'}
            </Text>
            <Text size="sm" color="secondary">
              {note}
            </Text>
          </Stack>
        </Stack>
      </Card>
    </li>
  );
}
