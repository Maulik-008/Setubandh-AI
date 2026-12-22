import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { Text } from '@astryxdesign/core/Text';
import { TopNav } from '@astryxdesign/core/TopNav';
import {
  BrandLockup,
  ColorModeToggle,
  LineIcon,
  PageHeaderProvider,
  PageHeaderSlot,
} from '@setubandh/ui';
import { LogOut } from 'lucide-react';
import { Link, Outlet, useLocation } from 'react-router';
import { useAdminSession } from '../auth/AdminSession';
import { humanize } from '../components/format';
import { AdminMark } from './AdminMark';
import { NAV_ITEMS } from './nav';

/** The signed-in admin app: side nav, top bar with the colour mode and sign-out, page outlet. */
export function AdminLayout() {
  const { pathname } = useLocation();
  const { state, signOut } = useAdminSession();
  const admin = state.status === 'signedIn' ? state.admin : null;
  const items = NAV_ITEMS.filter((item) => admin?.permissions.includes(item.permission));

  return (
    <PageHeaderProvider>
      <AppShell
        height="fill"
        mobileNav={{ breakpoint: 'lg' }}
        topNav={
          <TopNav
            label="Top bar"
            heading={
              // The brand column is as wide as the side nav plus the content's padding, so the title
              // starts where the page does. On a phone the mark alone leaves room for the title.
              <span className="flex min-w-0 items-center gap-3 lg:gap-0">
                <Link
                  to="/tenants"
                  className="flex shrink-0 rounded-full lg:w-[284px]"
                  aria-label="Setubandh AI Admin, tenants"
                >
                  <span className="hidden md:inline-flex">
                    <AdminMark />
                  </span>
                  <span className="inline-flex md:hidden">
                    <BrandLockup size="sm" hasWordmark={false} />
                  </span>
                </Link>
                <PageHeaderSlot />
              </span>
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
                <span className="hidden sm:flex">
                  <ColorModeToggle isCompact />
                </span>
                <span className="hidden sm:flex">
                  <Button
                    label="Sign out"
                    icon={<LineIcon icon={LogOut} />}
                    onClick={() => void signOut()}
                  />
                </span>
                {/* A phone keeps the title's room: the icon alone, with the same name. */}
                <span className="flex sm:hidden">
                  <Button
                    label="Sign out"
                    isIconOnly
                    icon={<LineIcon icon={LogOut} />}
                    onClick={() => void signOut()}
                  />
                </span>
              </span>
            }
          />
        }
        sideNav={
          <SideNav
            footer={
              <span className="flex px-3 py-2 sm:hidden">
                <ColorModeToggle />
              </span>
            }
          >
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
        <span className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-5 sm:px-6 lg:px-8">
          <Outlet />
        </span>
      </AppShell>
    </PageHeaderProvider>
  );
}
