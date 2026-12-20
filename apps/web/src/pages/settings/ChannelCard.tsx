import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import type {
  ChannelResponse,
  ChannelStatus,
  ChannelType,
  WaQualityRating,
} from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon } from '@setubandh/ui';
import type { ReactNode } from 'react';
import { CHANNEL_ICON } from '../../channels/channelIcons';
import { useTranslation } from 'react-i18next';

const CHIP_BASE = 'inline-flex size-11 shrink-0 items-center justify-center rounded-full';

/** Each channel's hue across the app (WhatsApp emerald, Messenger blue, Instagram coral). */
const CHANNEL_CHIP: Record<ChannelType, string> = {
  whatsapp: [CHIP_BASE, CATEGORY_CLASSES.emerald.chip, CATEGORY_CLASSES.emerald.glyph].join(' '),
  messenger: [CHIP_BASE, CATEGORY_CLASSES.blue.chip, CATEGORY_CLASSES.blue.glyph].join(' '),
  instagram: [CHIP_BASE, CATEGORY_CLASSES.coral.chip, CATEGORY_CLASSES.coral.glyph].join(' '),
};

const QUALITY_DOT: Record<WaQualityRating, StatusDotVariant> = {
  GREEN: 'success',
  YELLOW: 'warning',
  RED: 'error',
  UNKNOWN: 'neutral',
};

const STATUS_DOT: Record<ChannelStatus, StatusDotVariant> = {
  connected: 'success',
  needs_attention: 'warning',
  disconnected: 'neutral',
};

export interface ChannelActions {
  /** Owners and Admins (channels.manage); everyone else sees health only. */
  canManage: boolean;
  /** Whether the matching connect flow can open now (its SDK has loaded). */
  isReconnectReady: boolean;
  onReconnect: (channel: ChannelResponse) => void;
  onDisconnect: (channel: ChannelResponse) => void;
}

/**
 * One channel: its name, kind and status in words; why it needs attention and how to fix it;
 * when the last message arrived and the token expires; for WhatsApp also the number, display
 * name, quality and limit (M1-16, M1-26). Owners and Admins get Reconnect and Disconnect.
 */
export function ChannelCard({
  channel,
  actions,
}: {
  channel: ChannelResponse;
  actions?: ChannelActions;
}) {
  const { t, i18n } = useTranslation();
  const isWhatsapp = channel.type === 'whatsapp';
  const quality = channel.quality ?? 'UNKNOWN';
  const tierLabel = channel.tier
    ? t(`settings.channels.tiers.${channel.tier}`, { defaultValue: channel.tier })
    : null;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  const reason = channel.statusReason ?? 'unknown';
  const canReconnect = channel.status !== 'connected';
  return (
    <Card padding={5}>
      <Stack direction="horizontal" gap={4} align="start">
        <span className={CHANNEL_CHIP[channel.type]}>
          <LineIcon icon={CHANNEL_ICON[channel.type]} />
        </span>
        <Stack gap={3}>
          <Stack gap={1}>
            <Heading level={3}>{channel.name}</Heading>
            <Text color="secondary" size="sm">
              {t(`settings.channels.kind.${channel.type}`)}
            </Text>
            {channel.displayNumber ? (
              <Text color="secondary" hasTabularNumbers>
                {channel.displayNumber}
              </Text>
            ) : null}
          </Stack>
          <dl className="grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">
            <Fact label={t('settings.channels.statusLabel')}>
              <StatusLine
                variant={STATUS_DOT[channel.status]}
                label={t(`settings.channels.status.${channel.status}`)}
              />
            </Fact>
            {channel.verifiedName ? (
              <Fact label={t('settings.channels.verifiedName')}>
                <Text>{channel.verifiedName}</Text>
              </Fact>
            ) : null}
            {isWhatsapp ? (
              <Fact label={t('settings.channels.quality.label')}>
                <StatusLine
                  variant={QUALITY_DOT[quality]}
                  label={t(`settings.channels.quality.${quality}`)}
                />
              </Fact>
            ) : null}
            {tierLabel ? (
              <Fact label={t('settings.channels.tier')}>
                <Text>{tierLabel}</Text>
              </Fact>
            ) : null}
            <Fact label={t('settings.channels.lastMessage')}>
              <Text hasTabularNumbers>
                {channel.lastWebhookAt
                  ? when(channel.lastWebhookAt)
                  : t('settings.channels.noMessagesYet')}
              </Text>
            </Fact>
            {channel.tokenExpiresAt ? (
              <Fact label={t('settings.channels.tokenExpires')}>
                <Text hasTabularNumbers>{when(channel.tokenExpiresAt)}</Text>
              </Fact>
            ) : null}
            {channel.checkedAt ? (
              <Fact label={t('settings.channels.checkedAt')}>
                <Text hasTabularNumbers>{when(channel.checkedAt)}</Text>
              </Fact>
            ) : null}
          </dl>
          {channel.status === 'needs_attention' ? (
            <Banner
              status="warning"
              title={t(`settings.channels.reason.${reason}.title`)}
              description={t(`settings.channels.reason.${reason}.fix`)}
              collapsible={false}
            />
          ) : channel.status === 'disconnected' ? (
            <Banner
              status="info"
              title={t('settings.channels.disconnectedTitle')}
              description={t('settings.channels.disconnectedLead')}
              collapsible={false}
            />
          ) : null}
          {actions?.canManage ? (
            <Stack direction="horizontal" gap={3} wrap="wrap">
              {canReconnect ? (
                <Button
                  label={t('settings.channels.reconnect')}
                  aria-label={`${t('settings.channels.reconnect')} ${channel.name}`}
                  isDisabled={!actions.isReconnectReady}
                  tooltip={
                    actions.isReconnectReady ? undefined : t('settings.channels.reconnectLoading')
                  }
                  onClick={() => actions.onReconnect(channel)}
                />
              ) : null}
              {channel.status !== 'disconnected' ? (
                <Button
                  variant="destructive"
                  label={t('settings.channels.disconnect')}
                  aria-label={`${t('settings.channels.disconnect')} ${channel.name}`}
                  onClick={() => actions.onDisconnect(channel)}
                />
              ) : null}
            </Stack>
          ) : null}
        </Stack>
      </Stack>
    </Card>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>
        <Text color="secondary" size="sm">
          {label}
        </Text>
      </dt>
      <dd>{children}</dd>
    </>
  );
}

/** A dot always paired with its word: status is never colour alone. */
function StatusLine({ variant, label }: { variant: StatusDotVariant; label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <StatusDot variant={variant} label={label} />
      <Text>{label}</Text>
    </span>
  );
}
