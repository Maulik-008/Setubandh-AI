import { Link } from '@astryxdesign/core/Link';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import type { AdminChannelHealth, AdminChannelIssue } from '@setubandh/shared';
import { HeartPulse } from 'lucide-react';
import { useChannelHealth } from '../api/admin';
import { channelName, formatDateTime, humanize } from '../components/format';
import { ListState } from '../components/ListState';
import { PageHeader } from '../components/PageHeader';
import { ScrollableTable } from '../components/ScrollableTable';
import { usePageTitle } from '../components/usePageTitle';

type Row = AdminChannelHealth['items'][number];

const ISSUE: Record<AdminChannelIssue, string> = {
  needs_attention: 'Needs attention',
  disconnected: 'Disconnected',
  token_expiring: 'Token expires within 7 days',
  quality_low: 'Low WhatsApp quality',
};

/** Channels that need attention across every tenant (M1-30, FR-ADM-09 subset). */
export function ChannelsPage() {
  usePageTitle('Channel health');
  const health = useChannelHealth();
  const rows = health.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Channel health"
        lead="Channels that are flagged, disconnected, expiring soon or rated low, across tenants."
      />
      <ListState
        query={health}
        isEmpty={rows.length === 0}
        emptyIcon={HeartPulse}
        emptyTitle="Every channel is healthy"
        emptyLead="Flagged, disconnected or expiring channels show here."
      >
        <ScrollableTable label="Channels needing attention">
          <Table<Row>
            data={rows}
            idKey="channelId"
            columns={[
              {
                key: 'tenant',
                header: 'Tenant',
                renderCell: (r) => <Link href={`/tenants/${r.tenantId}`}>{r.tenantName}</Link>,
              },
              {
                key: 'channel',
                header: 'Channel',
                renderCell: (r) => (
                  <span className="flex flex-col">
                    <Text size="sm">{r.name}</Text>
                    <Text size="sm" color="secondary">
                      {channelName(r.type)}
                    </Text>
                  </span>
                ),
              },
              {
                key: 'issues',
                header: 'Issues',
                renderCell: (r) => (
                  <span className="flex flex-col">
                    {r.issues.map((issue) => (
                      <Text key={issue} size="sm">
                        {ISSUE[issue]}
                      </Text>
                    ))}
                    {r.channel.statusReason ? (
                      <Text size="sm" color="secondary">
                        {humanize(r.channel.statusReason)}
                      </Text>
                    ) : null}
                  </span>
                ),
              },
              {
                key: 'token',
                header: 'Token expires',
                renderCell: (r) => (
                  <Text size="sm">{formatDateTime(r.channel.tokenExpiresAt)}</Text>
                ),
              },
              {
                key: 'checked',
                header: 'Last checked',
                renderCell: (r) => <Text size="sm">{formatDateTime(r.channel.checkedAt)}</Text>,
              },
            ]}
          />
        </ScrollableTable>
      </ListState>
    </>
  );
}
