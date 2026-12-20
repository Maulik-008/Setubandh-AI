import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { Text } from '@astryxdesign/core/Text';
import { TopNav } from '@astryxdesign/core/TopNav';
import { ColorModeToggle, LineIcon } from '@setubandh/ui';
import { LogOut } from 'lucide-react';
import { Link, Outlet, useLocation } from 'react-router';
import { useAdminSession } from '../auth/AdminSession';
import { humanize } from '../components/format';
import { NAV_ITEMS } from './nav';

/** The signed-in admin app: side nav, top bar with the colour mode and sign-out, page outlet. */
export function AdminLayout() {
  const { pathname } = useLocation();
  const { state, signOut } = useAdminSession();
  const admin = state.status === 'signedIn' ? state.admin : null;
  const items = NAV_ITEMS.filter((item) => admin?.permissions.includes(item.permission));

  return (
    <AppShell
      height="fill"
      mobileNav={{ breakpoint: 'lg' }}
      topNav={
        <TopNav
          label="Top bar"
          heading={
            <Link
              to="/tenants"
              className="font-mono text-sm font-semibold tracking-tight text-primary"
              aria-label="Setubandh AI Admin, tenants"
            >
              Setubandh AI Admin
            </Link>
          }
          endContent={
            <span className="flex items-center gap-1 sm:gap-2">
              {admin ? (
                <span className="hidden flex-col items-end sm:flex">
                  <Text size="sm">{admin.name}</Text>
                  <Text size="sm" color="secondary">
                    {humanize(admin.role)}
                  </Text>
                </span>
              ) : null}
              <ColorModeToggle isCompact />
              <Button
                label="Sign out"
                icon={<LineIcon icon={LogOut} />}
                onClick={() => void signOut()}
              />
            </span>
          }
        />
      }
      sideNav={
        <SideNav>
          <SideNavSection title="Admin" isHeaderHidden>
            {items.map((item) => (
              <SideNavItem
                key={item.to}
                href={item.to}
                label={item.label}
                icon={<LineIcon icon={item.icon} />}
                isSelected={pathname.startsWith(item.to)}
              />
            ))}
          </SideNavSection>
        </SideNav>
      }
    >
      <span className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
        <Outlet />
      </span>
    </AppShell>
  );
}
