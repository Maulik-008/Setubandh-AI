import {
  WINDOW_WARNING_MS,
  MESSAGING_WINDOW_MS,
  windowState,
  type ChannelType,
} from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon, WindowRing, type WindowRingTone } from '@setubandh/ui';
import { CHANNEL_HUE, CHANNEL_ICON } from './channelIcons';

const SIZE = {
  sm: 'size-5 text-[11px]',
  md: 'size-7 text-[14px]',
  lg: 'size-9 text-[17px]',
} as const;

/**
 * A channel's glyph in its hue chip (redesign phase 0). Decorative: the channel's name must be in
 * nearby text. Same hue everywhere the channel appears, so the eye can sort by colour alone while
 * the text carries the meaning.
 */
export function ChannelChip({
  type,
  size = 'md',
}: {
  type: ChannelType;
  size?: keyof typeof SIZE;
}) {
  const palette = CATEGORY_CLASSES[CHANNEL_HUE[type]];
  return (
    <span
      className={[
        'grid shrink-0 place-items-center rounded-full',
        SIZE[size],
        palette.chip,
        palette.glyph,
      ].join(' ')}
      aria-hidden
      data-channel={type}
    >
      <LineIcon icon={CHANNEL_ICON[type]} />
    </span>
  );
}

/** The ring's tone and fill for a conversation's window (shared rule from `@setubandh/shared`). */
export function windowRing(
  channelType: ChannelType,
  windowExpiresAt: string | null,
  now: Date,
): { tone: WindowRingTone; remaining: number } {
  const state = windowState({ channelType, windowExpiresAt }, now);
  if (state.msLeft === null) return { tone: 'none', remaining: 0 };
  if (!state.open) return { tone: 'closed', remaining: 0 };
  const remaining = state.msLeft / MESSAGING_WINDOW_MS;
  return { tone: state.msLeft < WINDOW_WARNING_MS ? 'warning' : 'open', remaining };
}

/**
 * The channel chip inside the 24-hour WindowRing: the signature element on inbox rows and the
 * thread header. Decorative; the row or header states the window in words.
 */
export function ChannelWindow({
  type,
  windowExpiresAt,
  now,
  size = 28,
}: {
  type: ChannelType;
  windowExpiresAt: string | null;
  now: Date;
  size?: number;
}) {
  const { tone, remaining } = windowRing(type, windowExpiresAt, now);
  return (
    <WindowRing tone={tone} remaining={remaining} hue={CHANNEL_HUE[type]} size={size}>
      <ChannelChip type={type} size={size >= 34 ? 'md' : 'sm'} />
    </WindowRing>
  );
}
