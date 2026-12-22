import { Stack } from '@astryxdesign/core/Stack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { PageHeader } from '@setubandh/ui';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router';
import { useWorkspaceLine } from '../../shell/useWorkspaceLine';

export const SETTINGS_SECTIONS = [
  'workspace',
  'members',
  'channels',
  'saved-replies',
  'profile',
] as const;

/** Settings: one URL per tab (/settings/<section>), so links and browser back work. */
export function SettingsLayout() {
  const { t } = useTranslation();
  const section = useLocation().pathname.split('/')[2] ?? 'workspace';
  const context = useWorkspaceLine();
  return (
    <Stack gap={6}>
      <PageHeader title={t('nav.settings')} context={context} />
      <span className="block border-b border-border pb-3">
        <TabList
          value={section}
          // Each tab is a link, so the browser's own rules hold (Ctrl-click opens a new tab).
          onChange={() => undefined}
          size="sm"
          overflow="scroll"
        >
          {SETTINGS_SECTIONS.map((s) => (
            <Tab key={s} value={s} label={t(`settings.tabs.${s}`)} href={`/settings/${s}`} />
          ))}
        </TabList>
      </span>
      <Outlet />
    </Stack>
  );
}
