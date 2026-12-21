import { Card } from '@astryxdesign/core/Card';
import { Link } from '@astryxdesign/core/Link';
import { Stack } from '@astryxdesign/core/Stack';
import type { ChannelType } from '@setubandh/shared';
import {
  BrandLockup,
  CATEGORY_CLASSES,
  ColorModeToggle,
  LineIcon,
  WindowRing,
} from '@setubandh/ui';
import { MessagesSquare, Timer, UsersRound, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { ChannelChip } from '../../channels/ChannelChip';
import { CHANNEL_HUE } from '../../channels/channelIcons';
import { LegalLinks } from '../legal/LegalLayout';

const POINTS: { key: string; icon: LucideIcon; chip: string }[] = [
  {
    key: 'channels',
    icon: MessagesSquare,
    chip: ['bg-on-tint', CATEGORY_CLASSES.blue.glyph].join(' '),
  },
  { key: 'window', icon: Timer, chip: ['bg-on-tint', CATEGORY_CLASSES.amber.glyph].join(' ') },
  { key: 'team', icon: UsersRound, chip: ['bg-on-tint', CATEGORY_CLASSES.violet.glyph].join(' ') },
];
const CHANNELS: ChannelType[] = ['whatsapp', 'instagram', 'messenger'];

/**
 * Public auth screens (requirements §13.4; no dark side panels on auth pages). Redesign: the
 * lockup in the header, and from `lg` a pale blue showcase tile beside the form that says what
 * the product does in three lines (only shipped features, no numbers or quotes). Below `lg` the
 * form stands alone so it starts at the top of a phone.
 */
export function AuthLayout() {
  const { t } = useTranslation();
  return (
    <main className="flex min-h-dvh flex-col items-center bg-body px-4 py-6 sm:px-6">
      <header className="flex w-full max-w-5xl items-center justify-between">
        <Link href="/login" label={t('brand.home')}>
          <BrandLockup />
        </Link>
        <ColorModeToggle />
      </header>
      <section className="grid w-full max-w-5xl flex-1 items-center gap-8 py-10 lg:grid-cols-[minmax(0,1fr)_29rem]">
        <aside
          className="hidden flex-col gap-8 rounded-[28px] bg-tint-blue p-10 lg:flex"
          aria-labelledby="auth-aside-title"
        >
          <span className="flex items-center gap-2" aria-hidden>
            {CHANNELS.map((type, i) => (
              <WindowRing
                key={type}
                tone="open"
                remaining={[0.85, 0.55, 0.25][i] ?? 0}
                hue={CHANNEL_HUE[type]}
                size={44}
              >
                <span className="grid size-9 place-items-center rounded-full bg-on-tint">
                  <ChannelChip type={type} size="md" />
                </span>
              </WindowRing>
            ))}
          </span>
          <Stack gap={3}>
            <span className="font-mono text-[11px] tracking-wider text-chip-blue-ink uppercase">
              {t('auth.aside.eyebrow')}
            </span>
            <h2
              id="auth-aside-title"
              className="text-[32px] leading-[1.1] font-semibold tracking-tight text-balance text-primary"
            >
              {t('auth.aside.title')}
            </h2>
          </Stack>
          <ul className="flex flex-col gap-4">
            {POINTS.map(({ key, icon, chip }) => (
              <li key={key} className="flex items-start gap-3">
                <span
                  className={['grid size-8 shrink-0 place-items-center rounded-full', chip].join(
                    ' ',
                  )}
                  aria-hidden
                >
                  <LineIcon icon={icon} />
                </span>
                <span className="pt-1 text-[14px] text-pretty text-primary/80">
                  {t(`auth.aside.points.${key}`)}
                </span>
              </li>
            ))}
          </ul>
        </aside>
        <Card width="100%" maxWidth={464} padding={8}>
          <Stack gap={6}>
            <Outlet />
          </Stack>
        </Card>
      </section>
      <LegalLinks />
    </main>
  );
}
