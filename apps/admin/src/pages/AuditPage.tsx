import { Button } from '@astryxdesign/core/Button';
import { Link } from '@astryxdesign/core/Link';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { PLATFORM_AUDIT_ACTIONS } from '@setubandh/shared';
import { ScrollText } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { useAudit } from '../api/admin';
import { AuditTable } from '../components/AuditTable';
import { ListState } from '../components/ListState';
import { LoadMore } from '../components/LoadMore';
import { PageHeader } from '../components/PageHeader';
import { usePageTitle } from '../components/usePageTitle';

const ALL = 'all';
const isAction = (v: string | null): v is string =>
  (PLATFORM_AUDIT_ACTIONS as readonly string[]).includes(v ?? '');

/** Every admin action with its reason, newest first (M1-30, FR-ADM-18 subset). */
export function AuditPage() {
  usePageTitle('Audit log');
  const [params, setParams] = useSearchParams();
  const tenantId = params.get('tenantId') ?? undefined;
  const actionParam = params.get('action');
  const action = isAction(actionParam) ? actionParam : undefined;
  const audit = useAudit({ tenantId, action });
  const rows = audit.data?.pages.flatMap((p) => p.items) ?? [];

  const update = (next: { tenantId?: string; action?: string }) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) if (value) search.set(key, value);
    setParams(search, { replace: true });
  };

  return (
    <>
      <PageHeader title="Audit log" lead="Who changed what on the platform, when, and why." />
      <span className="flex flex-wrap items-end gap-3">
        <Selector
          label="Action"
          options={[
            { value: ALL, label: 'All actions' },
            ...PLATFORM_AUDIT_ACTIONS.map((a) => ({ value: a, label: a })),
          ]}
          value={action ?? ALL}
          onChange={(value) =>
            update({ tenantId, action: isAction(value ?? null) ? value : undefined })
          }
        />
        {tenantId || action ? <Button label="Clear filters" onClick={() => update({})} /> : null}
      </span>
      {tenantId ? (
        <Text color="secondary">
          Showing one tenant&apos;s entries. <Link href="/audit">Show every tenant</Link>
        </Text>
      ) : null}
      <ListState
        query={audit}
        isEmpty={rows.length === 0}
        emptyIcon={ScrollText}
        emptyTitle={tenantId || action ? 'No entries match' : 'No admin actions yet'}
        emptyLead={
          tenantId || action
            ? 'Clear the filters to see every entry.'
            : 'Sign-ins, suspensions, notes and replays are recorded here.'
        }
      >
        <AuditTable entries={rows} label="Audit log" />
        <LoadMore
          hasMore={audit.hasNextPage}
          isLoading={audit.isFetchingNextPage}
          onLoad={() => void audit.fetchNextPage()}
        />
      </ListState>
    </>
  );
}
