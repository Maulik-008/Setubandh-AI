import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import type { ChannelResponse } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { Radio } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChannels, useDisconnectChannel } from '../../api/channels';
import { useWorkspaceLimits } from '../../api/settings';
import { ApiError } from '../../api/client';
import { useSession } from '../../auth/SessionProvider';
import { usePageTitle } from '../../components/usePageTitle';
import { useCan } from '../../workspace/WorkspaceProvider';
import { ChannelRow } from './ChannelRow';
import { ConnectFacebook, type FacebookNotice } from './ConnectFacebook';
import { ConnectWhatsapp, type ConnectHandle, type ConnectNotice } from './ConnectWhatsapp';
import { SettingsSection } from './SettingsSection';
import { helpPath } from '../help/slugs';

/** Where Meta bills message fees (the reminder after a WhatsApp connect, plan §4.2). */
export const WHATSAPP_MANAGER_URL = 'https://business.facebook.com/wa/manage/home/';

/**
 * Settings › Channels (M1-16, M1-24; plan §4.2). Connect WhatsApp through Embedded Signup and
 * Facebook Pages with their Instagram accounts through Facebook Login; see the connected
 * channels with their health, Reconnect and Disconnect (M1-26).
 */
export function ChannelsSettingsPage() {
  const { t } = useTranslation();
  usePageTitle(t('settings.tabs.channels'));
  const { state } = useSession();
  const canManage = useCan('channels.manage');
  const channels = useChannels();
  // The server refuses over the limit; until the limits load, nothing is disabled here (M1-31).
  const limits = useWorkspaceLimits().data?.limits;
  const [notice, setNotice] = useState<ConnectNotice | null>(null);
  const [facebookNotice, setFacebookNotice] = useState<FacebookNotice | null>(null);
  const [disconnecting, setDisconnecting] = useState<ChannelResponse | null>(null);
  const whatsappFlow = useRef<ConnectHandle>(null);
  const facebookFlow = useRef<ConnectHandle>(null);
  const [whatsappReady, setWhatsappReady] = useState(false);
  const [facebookReady, setFacebookReady] = useState(false);

  const verified = state.status === 'signedIn' && state.user.emailVerified;
  const canLoad = canManage && verified;
  const list = channels.data?.channels ?? [];
  const whatsappCount = list.filter(
    (c) => c.type === 'whatsapp' && c.status !== 'disconnected',
  ).length;
  const limit = limits?.whatsapp ?? Infinity;
  const disabledReason = !canManage
    ? t('settings.channels.noPermission')
    : !verified
      ? t('settings.channels.verifyFirst')
      : whatsappCount >= limit
        ? t('settings.channels.limitReached', { count: limit })
        : undefined;

  const activeOf = (type: 'messenger' | 'instagram') =>
    list.filter((c) => c.type === type && c.status !== 'disconnected').length;
  const metaFull =
    limits !== undefined &&
    activeOf('messenger') >= limits.messenger &&
    activeOf('instagram') >= limits.instagram;
  const facebookDisabledReason = !canManage
    ? t('settings.channels.noPermission')
    : !verified
      ? t('settings.channels.verifyFirst')
      : metaFull
        ? t('settings.channels.facebook.limitReached', {
            pages: limits?.messenger,
            accounts: limits?.instagram,
          })
        : undefined;

  // One notice at a time: starting either connect clears the other's.
  const showNotice = (n: ConnectNotice | null) => {
    setFacebookNotice(null);
    setNotice(n);
  };
  const showFacebookNotice = (n: FacebookNotice | null) => {
    setNotice(null);
    setFacebookNotice(n);
  };

  const connectControl = (variant: 'primary' | 'secondary') => (
    <Stack direction="horizontal" gap={4} align="start" wrap="wrap">
      <ConnectWhatsapp
        ref={whatsappFlow}
        disabledReason={disabledReason}
        canLoad={canLoad}
        variant={variant}
        onNotice={showNotice}
        onReadyChange={setWhatsappReady}
      />
      <ConnectFacebook
        ref={facebookFlow}
        disabledReason={facebookDisabledReason}
        canLoad={canLoad}
        onNotice={showFacebookNotice}
        onReadyChange={setFacebookReady}
      />
    </Stack>
  );
  // Reconnect (M1-26) opens the same flow from the row's own click, so the popup is allowed.
  const actionsFor = (channel: ChannelResponse) => ({
    canManage: canLoad,
    isReconnectReady: channel.type === 'whatsapp' ? whatsappReady : facebookReady,
    onReconnect: (c: ChannelResponse) =>
      (c.type === 'whatsapp' ? whatsappFlow : facebookFlow).current?.start(),
    onDisconnect: setDisconnecting,
  });

  return (
    <SettingsSection title={t('settings.channels.title')} description={t('settings.channels.lead')}>
      <NoticeBanner notice={notice} />
      <FacebookNoticeBanner notice={facebookNotice} />
      {channels.isPending ? (
        <Skeleton height={120} />
      ) : channels.isLoadingError ? (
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
        <Stack gap={5}>
          <ul className="-mt-4 divide-y divide-border">
            {list.map((channel) => (
              <li key={channel.id}>
                <ChannelRow channel={channel} actions={actionsFor(channel)} />
              </li>
            ))}
          </ul>
          {whatsappCount > 0 ? <PaymentReminder /> : null}
          {disabledReason === undefined ? <BeforeYouConnect /> : null}
          {connectControl('secondary')}
        </Stack>
      )}
      <DisconnectDialog channel={disconnecting} onClose={() => setDisconnecting(null)} />
    </SettingsSection>
  );
}

/** Disconnect needs a confirmation that says what stops and what stays (FR-CH-05). */
function DisconnectDialog({
  channel,
  onClose,
}: {
  channel: ChannelResponse | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const disconnect = useDisconnectChannel();
  const showToast = useToast();
  return (
    <AlertDialog
      isOpen={channel !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('settings.channels.disconnectTitle', { name: channel?.name ?? '' })}
      description={t('settings.channels.disconnectLead')}
      actionLabel={t('settings.channels.disconnectConfirm')}
      cancelLabel={t('common.cancel')}
      isActionLoading={disconnect.isPending}
      onAction={async () => {
        if (!channel) return;
        try {
          await disconnect.mutateAsync(channel.id);
          showToast({ body: t('settings.channels.disconnected', { name: channel.name }) });
        } catch (e) {
          showToast({
            body: e instanceof ApiError ? e.message : t('common.unexpectedError'),
            type: 'error',
          });
        }
        onClose();
      }}
    />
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
      <span className="flex flex-col gap-1">
        <Link href={helpPath('connect-whatsapp')}>{t('help.connectWhatsApp')}</Link>
        <Link href={helpPath('connect-facebook-instagram')}>{t('help.connectFacebook')}</Link>
      </span>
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

function FacebookNoticeBanner({ notice }: { notice: FacebookNotice | null }) {
  const { t } = useTranslation();
  if (!notice) return null;
  if (notice.kind === 'success') {
    return (
      <Banner
        status="success"
        title={t('settings.channels.facebook.connected', {
          count: notice.channels.length,
          names: new Intl.ListFormat(undefined, { type: 'conjunction' }).format(
            notice.channels.map((c) => c.name),
          ),
        })}
      />
    );
  }
  if (notice.kind === 'cancelled') {
    return <Banner status="info" title={t('settings.channels.cancelled')} />;
  }
  return <Banner status="error" title={notice.message} />;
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
