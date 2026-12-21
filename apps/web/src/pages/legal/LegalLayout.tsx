import { Link } from '@astryxdesign/core/Link';
import { LEGAL_PAGES } from '@setubandh/shared';
import { ColorModeToggle } from '@setubandh/ui';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';

/** Public reading pages: legal documents and data deletion (M1-32), help (M1-35). Signed in or out. */
export function LegalLayout() {
  const { t } = useTranslation();
  return (
    <main className="flex min-h-dvh flex-col items-center bg-body px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex w-full max-w-5xl items-center justify-between">
        <Link href="/" label={t('brand.home')}>
          <span className="font-mono text-sm font-semibold tracking-tight text-primary">
            {t('brand.name')}
          </span>
        </Link>
        <ColorModeToggle />
      </header>
      <article className="flex w-full max-w-2xl flex-1 flex-col gap-8 py-10">
        <Outlet />
      </article>
      <LegalLinks />
    </main>
  );
}

/** The legal pages, data deletion and help, as a row of links (auth screens and reading pages). */
export function LegalLinks() {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('legal.nav')}
      className="flex w-full max-w-5xl flex-wrap justify-center gap-x-5 gap-y-2 py-4 text-sm"
    >
      {LEGAL_PAGES.map((page) => (
        <Link key={page.slug} href={page.path}>
          {page.title}
        </Link>
      ))}
      <Link href="/data-deletion">{t('legal.dataDeletion.title')}</Link>
      <Link href="/help">{t('help.title')}</Link>
    </nav>
  );
}
