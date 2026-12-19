import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { LineIcon } from '@setubandh/ui';
import { MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePageTitle } from '../../components/usePageTitle';
import { useCan } from '../../workspace/WorkspaceProvider';

/** Home (plan §4.3). Its checklist and numbers arrive with M1-28; until then a first-run state. */
export function HomePage() {
  const { t } = useTranslation();
  usePageTitle(t('nav.home'));
  // The server refuses invitations without members.manage; the button follows it (rule 3).
  const canInvite = useCan('members.manage');
  return (
    <Stack gap={6}>
      <Heading level={1}>{t('nav.home')}</Heading>
      <EmptyState
        headingLevel={2}
        icon={<LineIcon icon={MessagesSquare} />}
        title={t('home.empty.title')}
        description={t(canInvite ? 'home.empty.description' : 'home.empty.descriptionMember')}
        actions={
          canInvite ? (
            <Button variant="primary" href="/settings/members" label={t('home.empty.invite')} />
          ) : undefined
        }
      />
    </Stack>
  );
}
