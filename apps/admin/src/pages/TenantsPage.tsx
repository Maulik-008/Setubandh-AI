import { Button } from '@astryxdesign/core/Button';
import { Link } from '@astryxdesign/core/Link';
import { Selector } from '@astryxdesign/core/Selector';
import { proportional, Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  TENANT_STATUSES,
  type AdminTenantRow,
  type TenantStatus as Status,
} from '@setubandh/shared';
import { Building2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTenants } from '../api/admin';
import { formatDate, formatDateTime, formatNumber, humanize } from '../components/format';
import { ListState } from '../components/ListState';
import { LoadMore } from '../components/LoadMore';
import { PageHeader } from '../components/PageHeader';
import { ScrollableTable } from '../components/ScrollableTable';
import { TenantStatus } from '../components/TenantStatus';
import { usePageTitle } from '../components/usePageTitle';

const ALL = 'all';
const isStatus = (value: string | null): value is Status =>
  (TENANT_STATUSES as readonly string[]).includes(value ?? '');

/** Every workspace, newest first, with its size and activity (M1-30, P9-03). */
export function TenantsPage() {
  usePageTitle('Tenants');
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? undefined;
  const statusParam = params.get('status');
  const status = isStatus(statusParam) ? statusParam : undefined;
  const [text, setText] = useState(q ?? '');
  const tenants = useTenants({ q, status });
  const rows = tenants.data?.pages.flatMap((p) => p.items) ?? [];

  const update = (next: { q?: string; status?: Status }) => {
    const search = new URLSearchParams();
    if (next.q) search.set('q', next.q);
    if (next.status) search.set('status', next.status);
    setParams(search, { replace: true });
  };

  return (
    <>
      <PageHeader title="Tenants" lead="Workspaces on the platform, newest first." />
      <form
        role="search"
        aria-label="Find tenants"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          update({ q: text.trim() || undefined, status });
        }}
      >
        <span className="min-w-0 flex-1 basis-64">
          <TextInput
            type="search"
            label="Name, slug or owner email"
            value={text}
            onChange={setText}
            width="100%"
            autoComplete="off"
          />
        </span>
        <Selector
          label="Status"
          options={[
            { value: ALL, label: 'All statuses' },
            ...TENANT_STATUSES.map((s) => ({ value: s, label: humanize(s) })),
          ]}
          value={status ?? ALL}
          onChange={(value) =>
            update({ q, status: isStatus(value ?? null) ? (value as Status) : undefined })
          }
        />
        <Button type="submit" label="Search" />
      </form>
      <ListState
        query={tenants}
        isEmpty={rows.length === 0}
        emptyIcon={Building2}
        emptyTitle={q || status ? 'No tenants match' : 'No tenants yet'}
        emptyLead={
          q || status
            ? 'Try another name or email, or clear the status filter.'
            : 'Workspaces appear here when people sign up.'
        }
      >
        <ScrollableTable label="Tenants">
          <Table<AdminTenantRow>
            density="compact"
            data={rows}
            idKey="id"
            columns={[
              {
                key: 'name',
                header: 'Tenant',
                width: proportional(2, { minWidth: 200 }),
                renderCell: (r) => (
                  <span className="flex min-w-0 flex-col">
                    <Link href={`/tenants/${r.id}`}>{r.name}</Link>
                    <Text size="sm" color="secondary">
                      {r.ownerEmail ?? 'No owner'}
                    </Text>
                  </span>
                ),
              },
              {
                key: 'status',
                header: 'Status',
                renderCell: (r) => <TenantStatus status={r.status} />,
              },
              {
                key: 'members',
                header: 'Members',
                align: 'end',
                renderCell: (r) => <span className="tabular-nums">{formatNumber(r.members)}</span>,
              },
              {
                key: 'channels',
                header: 'Channels',
                align: 'end',
                renderCell: (r) => <span className="tabular-nums">{formatNumber(r.channels)}</span>,
              },
              {
                key: 'messages',
                header: 'Messages, 7 days',
                align: 'end',
                renderCell: (r) => (
                  <span className="tabular-nums">{formatNumber(r.messagesLast7Days)}</span>
                ),
              },
              {
                key: 'lastActive',
                header: 'Last active',
                width: proportional(1.3, { minWidth: 160 }),
                renderCell: (r) => <Text size="sm">{formatDateTime(r.lastActiveAt)}</Text>,
              },
              {
                key: 'created',
                header: 'Created',
                renderCell: (r) => <Text size="sm">{formatDate(r.createdAt)}</Text>,
              },
            ]}
          />
        </ScrollableTable>
        <LoadMore
          hasMore={tenants.hasNextPage}
          isLoading={tenants.isFetchingNextPage}
          onLoad={() => void tenants.fetchNextPage()}
        />
      </ListState>
    </>
  );
}
