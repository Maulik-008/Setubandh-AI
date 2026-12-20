import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { useToast } from '@astryxdesign/core/Toast';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useReplay, useWebhook } from '../api/admin';
import { errorMessage } from '../api/client';
import { useAdminCan } from '../auth/AdminSession';
import { describeAssets, eventState } from '../components/assets';
import { formatDateTime } from '../components/format';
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
      <span role="status" aria-label="Loading" className="flex flex-col gap-4">
        <Skeleton height={40} width="40%" />
        <Skeleton height={320} index={1} />
      </span>
    );
  }
  if (event.isError) {
    return (
      <Banner
        status="error"
        title={errorMessage(event.error)}
        endContent={<Button label="Try again" onClick={() => void event.refetch()} />}
      />
    );
  }
  const e = event.data;
  const facts: [string, string][] = [
    ['Received', formatDateTime(e.createdAt)],
    ['Tenant', e.tenantName ?? 'No tenant (unrouted)'],
    ['Assets', describeAssets(e.externalIds)],
    ['State', eventState(e)],
    ['Processed', formatDateTime(e.processedAt)],
  ];

  return (
    <>
      <Link href="/webhooks">Back to webhooks</Link>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <span className="flex min-w-0 flex-col gap-1">
          <Heading level={1}>Webhook event</Heading>
          <span className="font-mono text-sm break-all text-secondary">{e.id}</span>
        </span>
        {canReplay ? <Button label="Replay" onClick={() => setReplayOpen(true)} /> : null}
      </header>
      <Card padding={6}>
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
      <Card padding={6}>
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
