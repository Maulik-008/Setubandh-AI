import { Link } from '@astryxdesign/core/Link';
import { BrandLockup, ColorModeToggle } from '@setubandh/ui';
import { useTranslation } from 'react-i18next';

/** The header of the signed-out and reading pages: the lockup in a white pill and the colour mode. */
export function PublicHeader({ homeHref }: { homeHref: string }) {
  const { t } = useTranslation();
  return (
    <header className="flex w-full max-w-5xl items-center justify-between gap-3">
      <span className="inline-flex rounded-full bg-card px-4 py-2">
        <Link href={homeHref} label={t('brand.home')}>
          <BrandLockup />
        </Link>
      </span>
      <ColorModeToggle isCompact />
    </header>
  );
}
