import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { BETA_CHANNEL_LIMITS } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { Radio } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChannels } from '../../api/channels';
import { useSession } from '../../auth/SessionProvider';
import { usePageTitle } from '../../components/usePageTitle';
import { useCan } from '../../workspace/WorkspaceProvider';
import { ChannelCard } from './ChannelCard';
import { ConnectWhatsapp, type ConnectNotice } from './ConnectWhatsapp';
import { SettingsSection } from './SettingsSection';

/** Where Meta bills message fees (the reminder after a WhatsApp connect, plan §4.2). */
export const WHATSAPP_MANAGER_URL = 'https://business.facebook.com/wa/manage/home/';

/**
 * Settings › Channels (M1-16; plan §4.2). Connect WhatsApp through Embedded Signup, see the
 * connected numbers. Facebook and Instagram arrive with M1-24, disconnect and health with M1-26.
 */
export function ChannelsSettingsPage() {
  const { t } = useTranslation();
  usePageTitle(t('settings.tabs.channels'));
  const { state } = useSession();
  const canManage = useCan('channels.manage');
  const channels = useChannels();
  const [notice, setNotice] = useState<ConnectNotice | null>(null);

  const verified = state.status === 'signedIn' && state.user.emailVerified;
  const list = channels.data?.channels ?? [];
  const whatsappCount = list.filter(
    (c) => c.type === 'whatsapp' && c.status !== 'disconnected',
  ).length;
  const limit = BETA_CHANNEL_LIMITS.whatsapp;
  const disabledReason = !canManage
    ? t('settings.channels.noPermission')
    : !verified
      ? t('settings.channels.verifyFirst')
      : whatsappCount >= limit
        ? t('settings.channels.limitReached', { count: limit })
        : undefined;

  const connectControl = (variant: 'primary' | 'secondary') => (
    <ConnectWhatsapp disabledReason={disabledReason} variant={variant} onNotice={setNotice} />
  );

  return (
    <SettingsSection title={t('settings.channels.title')} description={t('settings.channels.lead')}>
      <NoticeBanner notice={notice} />
      {channels.isPending ? (
        <Skeleton height={120} />
      ) : channels.isError ? (
        <Banner
          status="error"
          title={t('settings.channels.loadFailed')}
          endContent={
            <Button label={t('settings.channels.retry')} onClick={() => void channels.refetch()} />
          }
        />
      ) : list.length === 0 ? (
        <EmptyState
          headingLevel={3}
          icon={<LineIcon icon={Radio} />}
          title={t('settings.channels.emptyTitle')}
          description={t('settings.channels.emptyLead')}
          actions={
            <Stack gap={5} align="center">
              {disabledReason === undefined ? <BeforeYouConnect /> : null}
              {connectControl('primary')}
            </Stack>
          }
        />
      ) : (
        <Stack gap={4}>
          {list.map((channel) => (
            <ChannelCard key={channel.id} channel={channel} />
          ))}
          {whatsappCount > 0 ? <PaymentReminder /> : null}
          {disabledReason === undefined ? <BeforeYouConnect /> : null}
          {connectControl('secondary')}
        </Stack>
      )}
    </SettingsSection>
  );
}

/** What the person needs to know before Meta's popup opens (spec: explanation first). */
function BeforeYouConnect() {
  const { t } = useTranslation();
  return (
    <Stack gap={2}>
      <Heading level={4}>{t('settings.channels.beforeTitle')}</Heading>
      <ul className="list-disc space-y-1 ps-5 text-start">
        {(['beforeNumber', 'beforeCode', 'beforePopup'] as const).map((key) => (
          <li key={key}>
            <Text color="secondary">{t(`settings.channels.${key}`)}</Text>
          </li>
        ))}
      </ul>
    </Stack>
  );
}

/** The link sits in the banner body (card background): on the tinted header it misses 4.5:1. */
function PaymentReminder() {
  const { t } = useTranslation();
  return (
    <Banner
      status="info"
      title={t('settings.channels.paymentTitle')}
      description={t('settings.channels.paymentLead')}
      collapsible={false}
    >
      <Link href={WHATSAPP_MANAGER_URL} isExternalLink>
        {t('settings.channels.paymentLink')}
      </Link>
    </Banner>
  );
}

function NoticeBanner({ notice }: { notice: ConnectNotice | null }) {
  const { t } = useTranslation();
  if (!notice) return null;
  if (notice.kind === 'success') {
    return (
      <Banner
        status="success"
        title={t('settings.channels.connected', { name: notice.channel.name })}
      />
    );
  }
  if (notice.kind === 'cancelled') {
    return <Banner status="info" title={t('settings.channels.cancelled')} />;
  }
  return <Banner status="error" title={notice.message} />;
}
