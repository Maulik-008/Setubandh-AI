import { LineIcon } from '@setubandh/ui';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { NAV_ITEMS } from './nav';

const PILL_BASE =
  'inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium transition-[background-color,color] duration-150 ease-out';
const PILL = [PILL_BASE, 'border border-border text-primary hover:bg-surface-2'].join(' ');
// Same quiet selection as the sidebar: a surface step and weight, not an accent fill.
const PILL_ACTIVE = [PILL_BASE, 'bg-surface-3 font-semibold text-primary'].join(' ');

/**
 * Below `lg` the sidebar becomes a horizontally scrollable pill row, so the main destinations
 * are always one tap away (requirements §13.4: never a hamburger-only app).
 */
export function MobileNavPills() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  return (
    <nav
      aria-label={t('shell.mainNav')}
      className="sticky top-0 z-10 -mx-4 -mt-5 mb-3 overflow-x-auto border-b border-border bg-body px-4 py-1 sm:-mx-6 sm:px-6 lg:hidden"
    >
      <ul className="flex gap-2">
        {NAV_ITEMS.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              // The same rule as the sidebar: Settings stays selected on every settings tab.
              aria-current={item.isActive(pathname) ? 'page' : undefined}
              className={item.isActive(pathname) ? PILL_ACTIVE : PILL}
            >
              <LineIcon icon={item.icon} />
              {t(item.labelKey)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
