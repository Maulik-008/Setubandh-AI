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
import { Camera, MessageCircle, MessagesSquare, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const CHIP_BASE = 'inline-flex size-11 shrink-0 items-center justify-center rounded-full';

/** Each channel's hue across the app (WhatsApp emerald, Messenger blue, Instagram coral). */
const CHANNEL_CHIP: Record<ChannelType, { className: string; icon: LucideIcon }> = {
  whatsapp: {
    className: [CHIP_BASE, CATEGORY_CLASSES.emerald.chip, CATEGORY_CLASSES.emerald.glyph].join(' '),
    icon: MessageCircle,
  },
  messenger: {
    className: [CHIP_BASE, CATEGORY_CLASSES.blue.chip, CATEGORY_CLASSES.blue.glyph].join(' '),
    icon: MessagesSquare,
  },
  instagram: {
    className: [CHIP_BASE, CATEGORY_CLASSES.coral.chip, CATEGORY_CLASSES.coral.glyph].join(' '),
    icon: Camera,
  },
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

/**
 * One connected channel: its name, kind and status in words; for WhatsApp also the number,
 * display name, quality and limit.
 */
export function ChannelCard({ channel }: { channel: ChannelResponse }) {
  const { t } = useTranslation();
  const chip = CHANNEL_CHIP[channel.type];
  const isWhatsapp = channel.type === 'whatsapp';
  const quality = channel.quality ?? 'UNKNOWN';
  const tierLabel = channel.tier
    ? t(`settings.channels.tiers.${channel.tier}`, { defaultValue: channel.tier })
    : null;
  return (
    <Card padding={5}>
      <Stack direction="horizontal" gap={4} align="start">
        <span className={chip.className}>
          <LineIcon icon={chip.icon} />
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
          </dl>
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
