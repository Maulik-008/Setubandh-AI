import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import type { ChannelResponse, ChannelStatus, WaQualityRating } from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon } from '@setubandh/ui';
import { MessageCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** WhatsApp's category hue across the app (emerald), as an icon chip. */
const WHATSAPP_CHIP = [
  'inline-flex size-11 shrink-0 items-center justify-center rounded-full',
  CATEGORY_CLASSES.emerald.chip,
  CATEGORY_CLASSES.emerald.glyph,
].join(' ');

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

/** One connected WhatsApp number: number, display name, status, quality and limit, in words. */
export function ChannelCard({ channel }: { channel: ChannelResponse }) {
  const { t } = useTranslation();
  const quality = channel.quality ?? 'UNKNOWN';
  const tierLabel = channel.tier
    ? t(`settings.channels.tiers.${channel.tier}`, { defaultValue: channel.tier })
    : null;
  return (
    <Card padding={5}>
      <Stack direction="horizontal" gap={4} align="start">
        <span className={WHATSAPP_CHIP}>
          <LineIcon icon={MessageCircle} />
        </span>
        <Stack gap={3}>
          <Stack gap={1}>
            <Heading level={3}>{channel.name}</Heading>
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
            <Fact label={t('settings.channels.quality.label')}>
              <StatusLine
                variant={QUALITY_DOT[quality]}
                label={t(`settings.channels.quality.${quality}`)}
              />
            </Fact>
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
