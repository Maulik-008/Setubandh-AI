import { Link } from '@astryxdesign/core/Link';
import { LEGAL_PAGES } from '@setubandh/shared';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router';
import { PublicHeader } from '../../components/PublicHeader';

const MAIN = 'flex min-h-dvh flex-col items-center px-4 py-6 sm:px-6 lg:px-8';
/** One soft hue per kind of page behind the white sheet: help teal, data deletion amber, legal blue. */
const WASH: Record<string, string> & { legal: string } = {
  help: 'bg-tint-teal/50',
  'data-deletion': 'bg-tint-amber/50',
  legal: 'bg-tint-blue/50',
};

/** Public reading pages: legal documents and data deletion (M1-32), help (M1-35). Signed in or out. */
export function LegalLayout() {
  const { pathname } = useLocation();
  return (
    <main className={[MAIN, WASH[pathname.split('/')[1] ?? ''] ?? WASH.legal].join(' ')}>
      <PublicHeader homeHref="/" />
      <span className="flex w-full max-w-3xl flex-1 flex-col py-8">
        <article className="flex flex-col gap-8 rounded-[24px] border border-border bg-card px-5 py-8 sm:p-10">
          <Outlet />
        </article>
      </span>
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
