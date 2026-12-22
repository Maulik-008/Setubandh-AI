import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { useToast } from '@astryxdesign/core/Toast';
import { StatusPill } from '@setubandh/ui';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useReplay, useWebhook } from '../api/admin';
import { errorMessage } from '../api/client';
import { useAdminCan } from '../auth/AdminSession';
import { describeAssets, eventState, eventTone, withoutTenant } from '../components/assets';
import { formatDateTime } from '../components/format';
import { PageHeader } from '../components/PageHeader';
import { ReasonDialog } from '../components/ReasonDialog';
import { usePageTitle } from '../components/usePageTitle';

/** One stored delivery with its payload, shown here and never logged (rule 7). */
export function WebhookDetailPage() {
  usePageTitle('Webhook event');
  const { id = '' } = useParams();
  const event = useWebhook(id);
  const canReplay = useAdminCan('webhooks.replay');
  const replay = useReplay();
  const showToast = useToast();
  const [isReplayOpen, setReplayOpen] = useState(false);

  if (event.isPending) {
    return (
      <>
        <PageHeader title="Webhook event" />
        <span role="status" aria-label="Loading" className="flex flex-col gap-4">
          <Skeleton height={36} width="40%" />
          <Skeleton height={320} index={1} />
        </span>
      </>
    );
  }
  if (event.isLoadingError) {
    return (
      <>
        <PageHeader title="Webhook event" />
        <Banner
          status="error"
          title={errorMessage(event.error)}
          endContent={<Button label="Try again" onClick={() => void event.refetch()} />}
        />
      </>
    );
  }
  const e = event.data;
  const facts: [string, string][] = [
    ['Received', formatDateTime(e.createdAt)],
    ['Tenant', e.tenantName ?? withoutTenant(e)],
    ['Assets', describeAssets(e.externalIds)],
    ['Processed', formatDateTime(e.processedAt)],
    ['Event id', e.id],
  ];

  return (
    <>
      <PageHeader
        title="Webhook event"
        lead={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/webhooks">Back to webhooks</Link>
            <StatusPill tone={eventTone(e)}>{eventState(e)}</StatusPill>
          </span>
        }
        actions={canReplay ? <Button label="Replay" onClick={() => setReplayOpen(true)} /> : null}
      />
      <Card padding={5}>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {facts.map(([term, value]) => (
            // HTML allows only <div> to group a term with its value inside <dl>.
            <div key={term} className="flex min-w-0 flex-col gap-1">
              <dt className="font-mono text-xs tracking-wider text-secondary uppercase">{term}</dt>
              <dd className="text-sm break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card padding={5}>
        <section aria-label="Payload" className="flex flex-col gap-3">
          <Heading level={2}>Payload</Heading>
          <pre
            tabIndex={0}
            aria-label="Payload as JSON"
            className="max-h-[60dvh] overflow-auto rounded-[12px] bg-surface-1 p-4 font-mono text-xs leading-relaxed focus-visible:outline-2 focus-visible:outline-ring"
          >
            {JSON.stringify(e.payload, null, 2)}
          </pre>
        </section>
      </Card>
      <ReasonDialog
        key={isReplayOpen ? 'open' : 'closed'}
        isOpen={isReplayOpen}
        title="Replay this event?"
        lead="The worker processes it again. Messages already stored are not stored twice; an unrouted event is routed again."
        submitLabel="Replay"
        onClose={() => setReplayOpen(false)}
        onSubmit={async (reason) => {
          await replay.mutateAsync({ ids: [e.id], reason });
          showToast({ body: 'Event queued again.' });
        }}
      />
    </>
  );
}
