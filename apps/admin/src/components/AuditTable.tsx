import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import type { AdminAuditEntry } from '@setubandh/shared';
import { formatDateTime } from './format';
import { ScrollableTable } from './ScrollableTable';

/** What changed, as "status: active → suspended" lines; a long list is summarised. */
export function describeChange(entry: AdminAuditEntry): string {
  const before = entry.before ?? {};
  const after = entry.after ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) => k !== 'ids',
  );
  const show = (v: unknown) =>
    v === null || v === undefined ? 'none' : typeof v === 'string' ? v : JSON.stringify(v);
  return keys
    .map((k) =>
      k in before ? `${k}: ${show(before[k])} → ${show(after[k])}` : `${k}: ${show(after[k])}`,
    )
    .join('; ');
}

export function AuditTable({
  entries,
  label,
  showTenant = true,
}: {
  entries: AdminAuditEntry[];
  label: string;
  showTenant?: boolean;
}) {
  return (
    <ScrollableTable label={label}>
      <Table<AdminAuditEntry>
        density="compact"
        data={entries}
        idKey="id"
        columns={[
          {
            key: 'when',
            header: 'When',
            renderCell: (e) => <Text size="sm">{formatDateTime(e.createdAt)}</Text>,
          },
          {
            key: 'action',
            header: 'Action',
            renderCell: (e) => <span className="font-mono text-sm">{e.action}</span>,
          },
          ...(showTenant
            ? [
                {
                  key: 'tenant',
                  header: 'Tenant',
                  renderCell: (e: AdminAuditEntry) => (
                    <Text size="sm">{e.tenantName ?? 'Platform'}</Text>
                  ),
                },
              ]
            : []),
          {
            key: 'admin',
            header: 'Admin',
            renderCell: (e) => <Text size="sm">{e.adminEmail ?? e.adminId}</Text>,
          },
          {
            key: 'change',
            header: 'Change and reason',
            renderCell: (e) => (
              <span className="flex min-w-0 max-w-prose flex-col">
                <Text size="sm">{describeChange(e) || 'No fields changed'}</Text>
                <Text size="sm" color="secondary">
                  {e.reason ? `Reason: ${e.reason}` : 'No reason recorded'}
                </Text>
              </span>
            ),
          },
        ]}
      />
    </ScrollableTable>
  );
}
