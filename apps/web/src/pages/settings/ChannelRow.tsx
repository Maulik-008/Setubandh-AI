import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import type { ChannelResponse, ChannelStatus, WaQualityRating } from '@setubandh/shared';
import { LineIcon, StatusPill, type StatusPillTone } from '@setubandh/ui';
import { ChevronDown, Unplug } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChannelHealth } from '../../api/channels';
import { ChannelChip } from '../../channels/ChannelChip';

const STATUS_TONE: Record<ChannelStatus, StatusPillTone> = {
  connected: 'success',
  needs_attention: 'warning',
  disconnected: 'neutral',
};

const QUALITY_DOT: Record<WaQualityRating, StatusDotVariant> = {
  GREEN: 'success',
  YELLOW: 'warning',
  RED: 'error',
  UNKNOWN: 'neutral',
};

/** Only a falling quality earns a place on the closed row; a good one waits in the details. */
const QUALITY_WARNING: Partial<Record<WaQualityRating, StatusPillTone>> = {
  YELLOW: 'warning',
  RED: 'error',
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
 * One channel as a row (redesign phase 7; M1-16, M1-26): name, kind, number and status at a
 * glance, and why it needs attention with the fix right under it. The rest of its health (quality,
 * limit, last message, expiry) opens on demand and is read again as it opens. Owners and Admins
 * get Reconnect beside the problem and Disconnect in the menu.
 */
export function ChannelRow({
  channel,
  actions,
}: {
  channel: ChannelResponse;
  actions?: ChannelActions;
}) {
  const { t } = useTranslation();
  const detailsId = useId();
  const [isOpen, setOpen] = useState(false);
  const health = useChannelHealth(channel.id, isOpen);
  const canManage = actions?.canManage ?? false;
  const reason = channel.statusReason ?? 'unknown';
  const qualityTone = channel.quality ? QUALITY_WARNING[channel.quality] : undefined;
  const identity = channel.displayNumber ?? (channel.username ? `@${channel.username}` : null);

  return (
    <article className="flex flex-col gap-4 py-4" aria-label={channel.name}>
      <span className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="flex min-w-0 flex-1 basis-56 items-center gap-3">
          <ChannelChip type={channel.type} size="lg" />
          <span className="flex min-w-0 flex-col">
            <Heading level={3}>
              <span className="break-words">{channel.name}</span>
            </Heading>
            <span className="flex flex-wrap items-center gap-x-2 font-mono text-[12px] text-secondary tabular-nums">
              <span>{t(`settings.channels.kind.${channel.type}`)}</span>
              {identity && identity !== channel.name ? <span>{identity}</span> : null}
            </span>
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {qualityTone && channel.quality ? (
            <StatusPill tone={qualityTone}>
              {t(`settings.channels.qualityWarning.${channel.quality}`)}
            </StatusPill>
          ) : null}
          <StatusPill tone={STATUS_TONE[channel.status]} isBusy={health.isFetching}>
            {t(`settings.channels.status.${channel.status}`)}
          </StatusPill>
          <Button
            size="sm"
            variant="ghost"
            label={t('settings.channels.details')}
            aria-label={t('settings.channels.detailsFor', { name: channel.name })}
            aria-expanded={isOpen}
            aria-controls={detailsId}
            endContent={
              <span
                className={
                  isOpen
                    ? 'inline-flex rotate-180 motion-safe:transition-transform'
                    : 'inline-flex motion-safe:transition-transform'
                }
              >
                <LineIcon icon={ChevronDown} />
              </span>
            }
            onClick={() => setOpen((open) => !open)}
          />
          {canManage && channel.status !== 'disconnected' ? (
            <MoreMenu
              size="sm"
              label={t('settings.channels.menuFor', { name: channel.name })}
              alignment="end"
              items={[
                {
                  id: 'disconnect',
                  label: t('settings.channels.disconnect'),
                  icon: <LineIcon icon={Unplug} />,
                  variant: 'destructive',
                  onClick: () => actions?.onDisconnect(channel),
                },
              ]}
            />
          ) : null}
        </span>
      </span>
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
      {actions && canManage && channel.status !== 'connected' ? (
        <span className="flex">
          <Button
            label={t('settings.channels.reconnect')}
            aria-label={`${t('settings.channels.reconnect')} ${channel.name}`}
            isDisabled={!actions.isReconnectReady}
            tooltip={actions.isReconnectReady ? undefined : t('settings.channels.reconnectLoading')}
            onClick={() => actions.onReconnect(channel)}
          />
        </span>
      ) : null}
      <span id={detailsId} hidden={!isOpen} className={isOpen ? 'block' : undefined}>
        {isOpen ? (
          // The list's copy shows at once and the fresh health replaces it. The row's own status
          // stays with the list, which live events keep current.
          <ChannelDetails
            channel={{ ...channel, ...health.data }}
            note={
              health.isFetching
                ? t('settings.channels.refreshing')
                : health.isLoadingError
                  ? t('settings.channels.refreshFailed')
                  : null
            }
          />
        ) : null}
      </span>
    </article>
  );
}

/** The full health of one channel (M1-26), as label and value pairs on a quiet surface. */
function ChannelDetails({ channel, note }: { channel: ChannelResponse; note: string | null }) {
  const { t, i18n } = useTranslation();
  const when = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  const quality = channel.quality ?? 'UNKNOWN';
  const tierLabel = channel.tier
    ? t(`settings.channels.tiers.${channel.tier}`, { defaultValue: channel.tier })
    : null;
  return (
    <span className="flex flex-col gap-3 rounded-[18px] bg-surface-2 p-4">
      <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {channel.verifiedName ? (
          <Fact label={t('settings.channels.verifiedName')}>{channel.verifiedName}</Fact>
        ) : null}
        {channel.type === 'whatsapp' ? (
          <Fact label={t('settings.channels.quality.label')}>
            {/* A dot always paired with its word: never colour alone. */}
            <span className="inline-flex items-center gap-2">
              <StatusDot
                variant={QUALITY_DOT[quality]}
                label={t(`settings.channels.quality.${quality}`)}
              />
              <span>{t(`settings.channels.quality.${quality}`)}</span>
            </span>
          </Fact>
        ) : null}
        {tierLabel ? <Fact label={t('settings.channels.tier')}>{tierLabel}</Fact> : null}
        <Fact label={t('settings.channels.lastMessage')}>
          {channel.lastWebhookAt
            ? when(channel.lastWebhookAt)
            : t('settings.channels.noMessagesYet')}
        </Fact>
        {channel.tokenExpiresAt ? (
          <Fact label={t('settings.channels.tokenExpires')}>{when(channel.tokenExpiresAt)}</Fact>
        ) : null}
        {channel.checkedAt ? (
          <Fact label={t('settings.channels.checkedAt')}>{when(channel.checkedAt)}</Fact>
        ) : null}
      </dl>
      <span role="status" className="font-mono text-[12px] text-secondary empty:hidden">
        {note}
      </span>
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="font-mono text-[12px] text-secondary">{label}</dt>
      <dd>
        <Text hasTabularNumbers>{children}</Text>
      </dd>
    </div>
  );
}
