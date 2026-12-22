import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { HOME_CHECKLIST_ITEMS, type ChannelResponse } from '@setubandh/shared';
import { LineIcon, PageHeader } from '@setubandh/ui';
import { MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useChannels } from '../../api/channels';
import { useHomeSummary } from '../../api/home';
import { usePageTitle } from '../../components/usePageTitle';
import { useSession } from '../../auth/SessionProvider';
import { useWorkspaceLine } from '../../shell/useWorkspaceLine';
import { useCan } from '../../workspace/WorkspaceProvider';
import { ChannelRow } from '../settings/ChannelRow';
import { HomeNumbers } from './home/HomeNumbers';
import { SetupChecklist } from './home/SetupChecklist';
import { WaitingList } from './home/WaitingList';

/**
 * Home (M1-28, plan §4.3): the setup checklist until it is done, today's numbers, who is waiting
 * for a reply and each channel's health. With no active channel, a first-run state instead.
 */
export function HomePage() {
  const { t } = useTranslation();
  usePageTitle(t('nav.home'));
  const context = useWorkspaceLine();
  const summary = useHomeSummary();
  const channels = useChannels();
  const active = (channels.data?.channels ?? []).filter((c) => c.status !== 'disconnected');
  const hasChannels = active.length > 0;
  const checklist = summary.data?.checklist ?? null;
  const showChecklist = !!checklist && HOME_CHECKLIST_ITEMS.some((item) => !checklist[item]);

  const loading = summary.isPending || channels.isPending;
  const failed = summary.isLoadingError || channels.isLoadingError;

  return (
    <Stack gap={6}>
      <PageHeader title={t('nav.home')} context={context} />
      <Stack direction="horizontal" justify="between" align="end" gap={3} wrap="wrap">
        <HomeGreeting waiting={summary.data?.waiting.total ?? null} />
        {hasChannels ? (
          <Button variant="primary" href="/inbox" label={t('home.openInbox')} />
        ) : null}
      </Stack>
      {failed ? (
        <Banner
          status="error"
          container="section"
          title={t('home.loadFailed')}
          collapsible={false}
          endContent={
            <Button
              size="sm"
              label={t('common.retry')}
              onClick={() => {
                if (summary.isLoadingError) void summary.refetch();
                if (channels.isLoadingError) void channels.refetch();
              }}
            />
          }
        />
      ) : loading ? (
        <Stack gap={4}>
          <span className="sr-only" role="status">
            {t('common.loading')}
          </span>
          <Skeleton height={120} />
          <Skeleton height={240} />
        </Stack>
      ) : (
        <>
          {showChecklist && checklist ? <SetupChecklist checklist={checklist} /> : null}
          {hasChannels && summary.data ? (
            <>
              <HomeNumbers metrics={summary.data.metrics} />
              <WaitingList waiting={summary.data.waiting} />
              <ChannelHealth channels={active} />
            </>
          ) : (
            <FirstChannel />
          )}
        </>
      )}
    </Stack>
  );
}

/** The part of the day, from the local clock, for the greeting (redesign micro-moment). */
export function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

/** The greeting, with a mono line for today's date and who is waiting (the h1 is in the top bar). */
function HomeGreeting({ waiting }: { waiting: number | null }) {
  const { t, i18n } = useTranslation();
  const { state } = useSession();
  const now = new Date();
  const first = state.status === 'signedIn' ? state.user.name.split(/\s+/)[0] : '';
  const date = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      {first ? (
        <Text as="p" size="2xl" weight="semibold">
          <span className="text-balance">
            {t(`home.greeting.${partOfDay(now.getHours())}`, { name: first })}
          </span>
        </Text>
      ) : null}
      <span className="font-mono text-[12px] text-secondary tabular-nums">
        {date}
        {waiting ? ` · ${t('home.waitingNow', { count: waiting })}` : ''}
      </span>
    </span>
  );
}

/** Each active channel's health, as Settings shows it without the actions (M1-26). */
function ChannelHealth({ channels }: { channels: ChannelResponse[] }) {
  const { t } = useTranslation();
  const needsAttention = channels.some((c) => c.status === 'needs_attention');
  return (
    <section aria-labelledby="home-channels">
      <Stack gap={3}>
        <Stack direction="horizontal" gap={3} align="center" wrap="wrap">
          <Heading level={2} id="home-channels">
            {t('home.channels.title')}
          </Heading>
          {needsAttention ? <Link href="/settings/channels">{t('home.channels.fix')}</Link> : null}
        </Stack>
        <ul className="divide-y divide-border rounded-[24px] border border-border px-5">
          {channels.map((channel) => (
            <li key={channel.id}>
              <ChannelRow channel={channel} />
            </li>
          ))}
        </ul>
      </Stack>
    </section>
  );
}

/** No active channel yet (plan §4.3 empty state). The connect flows live in Settings › Channels. */
function FirstChannel() {
  const { t } = useTranslation();
  const canConnect = useCan('channels.manage');
  return (
    <EmptyState
      headingLevel={2}
      icon={<LineIcon icon={MessagesSquare} />}
      title={t('home.empty.title')}
      description={t(canConnect ? 'home.empty.description' : 'home.empty.descriptionMember')}
      actions={
        canConnect ? (
          <span className="flex flex-wrap justify-center gap-2">
            <Button
              variant="primary"
              href="/settings/channels"
              label={t('home.empty.connectWhatsapp')}
            />
            <Button href="/settings/channels" label={t('home.empty.connectMeta')} />
          </span>
        ) : undefined
      }
    />
  );
}
