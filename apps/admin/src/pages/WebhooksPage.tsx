import { Button } from '@astryxdesign/core/Button';
import { Link } from '@astryxdesign/core/Link';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { AdminWebhookRow } from '@setubandh/shared';
import { StatusPill } from '@setubandh/ui';
import { Webhook } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useReplay, useWebhooks } from '../api/admin';
import { useAdminCan } from '../auth/AdminSession';
import { describeAssets, eventState, eventTone, withoutTenant } from '../components/assets';
import { formatDateTime } from '../components/format';
import { ListState } from '../components/ListState';
import { LoadMore } from '../components/LoadMore';
import { PageHeader } from '../components/PageHeader';
import { ReasonDialog } from '../components/ReasonDialog';
import { ScrollableTable } from '../components/ScrollableTable';
import { usePageTitle } from '../components/usePageTitle';

const REPLAY_BATCH = 100;

/** Stored Meta deliveries, newest first, and replay (M1-30, P9-06). */
export function WebhooksPage() {
  usePageTitle('Webhooks');
  const [params, setParams] = useSearchParams();
  const tenantId = params.get('tenantId') ?? undefined;
  const unrouted = params.get('unrouted') === 'true' ? 'true' : undefined;
  const assetId = params.get('assetId') ?? undefined;
  const [assetText, setAssetText] = useState(assetId ?? '');
  const [assetError, setAssetError] = useState<string | null>(null);
  const [isReplayOpen, setReplayOpen] = useState(false);
  const canReplay = useAdminCan('webhooks.replay');
  const events = useWebhooks({ tenantId, unrouted, assetId });
  const replay = useReplay();
  const showToast = useToast();
  const rows = events.data?.pages.flatMap((p) => p.items) ?? [];
  const toReplay = rows.slice(0, REPLAY_BATCH);
  const isFiltered = Boolean(tenantId || unrouted || assetId);

  const update = (next: { tenantId?: string; unrouted?: 'true'; assetId?: string }) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) if (value) search.set(key, value);
    setParams(search, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Webhooks"
        lead="Meta deliveries as they were stored. Payloads open on the event page."
        actions={
          canReplay && rows.length > 0 ? (
            <Button
              label={`Replay ${toReplay.length === 1 ? 'this event' : `these ${toReplay.length} events`}`}
              onClick={() => setReplayOpen(true)}
            />
          ) : null
        }
      />
      <form
        role="search"
        aria-label="Filter webhook events"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const value = assetText.trim();
          if (value && !/^\d{1,30}$/.test(value)) {
            setAssetError('Asset ids are digits only, like a phone number id or Page id.');
            return;
          }
          setAssetError(null);
          update({ tenantId, unrouted, assetId: value || undefined });
        }}
      >
        <span className="min-w-0 flex-1 basis-64">
          <TextInput
            label="Meta asset id"
            description="Phone number id, WABA id, Page id or Instagram account id."
            value={assetText}
            onChange={setAssetText}
            inputMode="numeric"
            width="100%"
            autoComplete="off"
            status={assetError ? { type: 'error', message: assetError } : undefined}
          />
        </span>
        <SegmentedControl
          label="Show"
          value={unrouted ? 'unrouted' : 'all'}
          onChange={(value) =>
            update({ tenantId, assetId, unrouted: value === 'unrouted' ? 'true' : undefined })
          }
        >
          <SegmentedControlItem value="all" label="All events" />
          <SegmentedControlItem value="unrouted" label="Only unrouted" />
        </SegmentedControl>
        <Button type="submit" label="Filter" />
      </form>
      {tenantId ? (
        <Text color="secondary">
          Showing one tenant&apos;s events. <Link href="/webhooks">Show every tenant</Link>
        </Text>
      ) : null}
      <ListState
        query={events}
        isEmpty={rows.length === 0}
        emptyIcon={Webhook}
        emptyTitle={isFiltered ? 'No events match' : 'No webhook events yet'}
        emptyLead={
          isFiltered
            ? 'Clear a filter or try another asset id.'
            : 'Deliveries from Meta appear here as soon as they are stored.'
        }
      >
        <ScrollableTable label="Webhook events">
          <Table<AdminWebhookRow>
            density="compact"
            data={rows}
            idKey="id"
            columns={[
              {
                key: 'time',
                header: 'Received',
                renderCell: (r) => (
                  <Link href={`/webhooks/${r.id}`}>{formatDateTime(r.createdAt)}</Link>
                ),
              },
              {
                key: 'tenant',
                header: 'Tenant',
                renderCell: (r) =>
                  r.tenantId ? (
                    <Link href={`/tenants/${r.tenantId}`}>{r.tenantName ?? r.tenantId}</Link>
                  ) : (
                    <Text size="sm">{withoutTenant(r)}</Text>
                  ),
              },
              {
                key: 'assets',
                header: 'Assets',
                renderCell: (r) => (
                  <span className="font-mono text-sm">{describeAssets(r.externalIds)}</span>
                ),
              },
              {
                key: 'state',
                header: 'State',
                renderCell: (r) => <StatusPill tone={eventTone(r)}>{eventState(r)}</StatusPill>,
              },
            ]}
          />
        </ScrollableTable>
        <LoadMore
          hasMore={events.hasNextPage}
          isLoading={events.isFetchingNextPage}
          onLoad={() => void events.fetchNextPage()}
        />
      </ListState>
      <ReasonDialog
        key={isReplayOpen ? 'open' : 'closed'}
        isOpen={isReplayOpen}
        title={`Replay ${toReplay.length === 1 ? '1 event' : `${toReplay.length} events`}?`}
        lead="The worker processes them again. Messages already stored are not stored twice."
        submitLabel="Replay"
        onClose={() => setReplayOpen(false)}
        onSubmit={async (reason) => {
          const { queued } = await replay.mutateAsync({ ids: toReplay.map((r) => r.id), reason });
          showToast({ body: `${queued} ${queued === 1 ? 'event' : 'events'} queued again.` });
        }}
      />
    </>
  );
}
