import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { proportional, Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useToast } from '@astryxdesign/core/Toast';
import {
  ADMIN_NOTE_MAX,
  type AdminTenantDetail,
  type ChannelResponse,
  type ChannelStatus,
} from '@setubandh/shared';
import { StatusPill, type StatusPillTone } from '@setubandh/ui';
import { useState, type ReactNode } from 'react';
import { Navigate, useParams } from 'react-router';
import { useTenant, useTenantAction } from '../api/admin';
import { errorMessage } from '../api/client';
import { useAdminCan } from '../auth/AdminSession';
import { AuditTable } from '../components/AuditTable';
import { LimitsSection } from '../components/LimitsSection';
import { channelName, formatDate, formatDateTime, humanize } from '../components/format';
import { PageHeader } from '../components/PageHeader';
import { ReasonDialog } from '../components/ReasonDialog';
import { ScrollableTable } from '../components/ScrollableTable';
import { TenantStatus } from '../components/TenantStatus';
import { usePageTitle } from '../components/usePageTitle';

type Member = AdminTenantDetail['members'][number];

/** One URL per tab (`/tenants/:id/:tab`, requirements §13.4), so links and back work. */
const TABS = ['overview', 'members', 'channels', 'activity'] as const;
type TabName = (typeof TABS)[number];
const isTab = (value: string): value is TabName => (TABS as readonly string[]).includes(value);

const CHANNEL_TONE: Record<ChannelStatus, StatusPillTone> = {
  connected: 'success',
  needs_attention: 'warning',
  disconnected: 'neutral',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card padding={5}>
      <section aria-label={title} className="flex flex-col gap-4">
        <Heading level={2}>{title}</Heading>
        {children}
      </section>
    </Card>
  );
}

/** One workspace (M1-30): profile, note and limits, members, channels with health, recent actions. */
export function TenantDetailPage() {
  const { id = '', tab = 'overview' } = useParams();
  const tenant = useTenant(id);
  usePageTitle(tenant.data?.name ?? 'Tenant');
  const canSuspend = useAdminCan('tenants.suspend');
  const canNote = useAdminCan('tenants.note');
  const action = useTenantAction(id);
  const showToast = useToast();
  const [dialog, setDialog] = useState<'suspend' | 'unsuspend' | 'note' | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);

  if (!isTab(tab)) return <Navigate to={`/tenants/${id}`} replace />;
  if (tenant.isPending) {
    return (
      <>
        <PageHeader title="Tenant" />
        <span role="status" aria-label="Loading" className="flex flex-col gap-4">
          <Skeleton height={36} width="40%" />
          <Skeleton height={160} index={1} />
          <Skeleton height={160} index={2} />
        </span>
      </>
    );
  }
  if (tenant.isLoadingError) {
    return (
      <>
        <PageHeader title="Tenant" />
        <Banner
          status="error"
          title={errorMessage(tenant.error)}
          endContent={<Button label="Try again" onClick={() => void tenant.refetch()} />}
        />
      </>
    );
  }
  const t = tenant.data;
  const isSuspended = t.status === 'suspended';
  const tabPath = (name: string) =>
    name === 'overview' ? `/tenants/${id}` : `/tenants/${id}/${name}`;
  const tabLabel: Record<TabName, string> = {
    overview: 'Overview',
    members: `Members ${t.members.length}`,
    channels: `Channels ${t.channels.length}`,
    activity: 'Activity',
  };
  const openNote = () => {
    setNote(t.internalNote ?? '');
    setNoteError(null);
    setDialog('note');
  };

  return (
    <>
      <PageHeader
        title={t.name}
        context={t.slug}
        lead={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/tenants">Back to tenants</Link>
            <TenantStatus status={t.status} />
          </span>
        }
        actions={
          <span className="flex flex-wrap gap-2">
            {canNote ? <Button label="Edit note" onClick={openNote} /> : null}
            {canSuspend ? (
              <Button
                variant={isSuspended ? 'secondary' : 'destructive'}
                label={isSuspended ? 'Unsuspend' : 'Suspend'}
                onClick={() => setDialog(isSuspended ? 'unsuspend' : 'suspend')}
              />
            ) : null}
          </span>
        }
      />
      {isSuspended ? (
        <Banner
          status="warning"
          title="Suspended: members can sign in and messages still arrive, but nothing can be sent."
        />
      ) : null}

      <TabList
        value={tab}
        // Each tab is a link, so the browser's own rules hold (Ctrl-click opens a new tab).
        onChange={() => undefined}
        size="sm"
        overflow="scroll"
      >
        {TABS.map((name) => (
          <Tab key={name} value={name} label={tabLabel[name]} href={tabPath(name)} />
        ))}
      </TabList>

      {tab === 'overview' ? (
        <>
          <Section title="Profile">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['Country', t.country],
                ['Currency', t.currency],
                ['Time zone', t.timezone],
                ['Created', formatDate(t.createdAt)],
              ].map(([term, value]) => (
                // HTML allows only <div> to group a term with its value inside <dl>.
                <div key={term} className="flex flex-col gap-1">
                  <dt className="font-mono text-xs tracking-wider text-secondary uppercase">
                    {term}
                  </dt>
                  <dd className="text-sm">{value}</dd>
                </div>
              ))}
            </dl>
            <span className="flex flex-col gap-1">
              <Text size="sm" color="secondary">
                Internal note (admins only)
              </Text>
              <Text>{t.internalNote ?? 'No note yet.'}</Text>
            </span>
            <span className="flex flex-wrap gap-4">
              <Link href={`/webhooks?tenantId=${t.id}`}>Webhook events for this tenant</Link>
              <Link href={`/audit?tenantId=${t.id}`}>Full audit log for this tenant</Link>
            </span>
          </Section>

          <Section title="Limits">
            <LimitsSection tenant={t} />
          </Section>
        </>
      ) : null}

      {tab === 'members' ? (
        <Section title="Members">
          <ScrollableTable label="Members">
            <Table<Member>
              density="compact"
              data={t.members}
              idKey="membershipId"
              columns={[
                { key: 'name', header: 'Name', renderCell: (m) => <Text size="sm">{m.name}</Text> },
                {
                  key: 'email',
                  width: proportional(2, { minWidth: 200 }),
                  header: 'Email',
                  renderCell: (m) => <Text size="sm">{m.email}</Text>,
                },
                {
                  key: 'role',
                  header: 'Role',
                  renderCell: (m) => <Text size="sm">{humanize(m.role)}</Text>,
                },
                {
                  key: 'status',
                  header: 'Status',
                  renderCell: (m) => (
                    <StatusPill tone={m.status === 'active' ? 'success' : 'neutral'}>
                      {humanize(m.status)}
                    </StatusPill>
                  ),
                },
              ]}
            />
          </ScrollableTable>
        </Section>
      ) : null}

      {tab === 'channels' ? (
        <Section title="Channels">
          {t.channels.length === 0 ? (
            <Text color="secondary">No channels connected.</Text>
          ) : (
            <ScrollableTable label="Channels">
              <Table<ChannelResponse>
                density="compact"
                data={t.channels}
                idKey="id"
                columns={[
                  {
                    key: 'name',
                    header: 'Channel',
                    renderCell: (c) => (
                      <span className="flex flex-col">
                        <Text size="sm">{c.name}</Text>
                        <Text size="sm" color="secondary">
                          {channelName(c.type)}
                        </Text>
                      </span>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Status',
                    renderCell: (c) => (
                      <span className="flex flex-col items-start gap-1">
                        <StatusPill tone={CHANNEL_TONE[c.status]}>{humanize(c.status)}</StatusPill>
                        {c.statusReason ? (
                          <Text size="sm" color="secondary">
                            {humanize(c.statusReason)}
                          </Text>
                        ) : null}
                      </span>
                    ),
                  },
                  {
                    key: 'quality',
                    header: 'Quality',
                    renderCell: (c) => (
                      <Text size="sm">
                        {c.quality ? humanize(c.quality.toLowerCase()) : 'Not rated'}
                      </Text>
                    ),
                  },
                  {
                    key: 'token',
                    header: 'Token expires',
                    renderCell: (c) => <Text size="sm">{formatDateTime(c.tokenExpiresAt)}</Text>,
                  },
                  {
                    key: 'webhook',
                    header: 'Last webhook',
                    renderCell: (c) => <Text size="sm">{formatDateTime(c.lastWebhookAt)}</Text>,
                  },
                ]}
              />
            </ScrollableTable>
          )}
        </Section>
      ) : null}

      {tab === 'activity' ? (
        <Section title="Recent admin actions">
          {t.recentActions.length === 0 ? (
            <Text color="secondary">No admin has changed this tenant.</Text>
          ) : (
            <AuditTable entries={t.recentActions} label="Recent admin actions" showTenant={false} />
          )}
        </Section>
      ) : null}

      <ReasonDialog
        key={`status-${dialog ?? 'closed'}`}
        isOpen={dialog === 'suspend' || dialog === 'unsuspend'}
        title={dialog === 'unsuspend' ? `Unsuspend ${t.name}?` : `Suspend ${t.name}?`}
        lead={
          dialog === 'unsuspend'
            ? 'Sending starts again at once and the previous status comes back.'
            : 'Sending stops at once, including queued messages. Members can still sign in and messages still arrive.'
        }
        submitLabel={dialog === 'unsuspend' ? 'Unsuspend' : 'Suspend'}
        isDestructive={dialog === 'suspend'}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const kind = dialog === 'unsuspend' ? 'unsuspend' : 'suspend';
          await action.mutateAsync({ action: kind, reason });
          showToast({
            body: kind === 'suspend' ? `${t.name} is suspended.` : `${t.name} is active again.`,
          });
        }}
      />
      <ReasonDialog
        key={`note-${dialog === 'note' ? 'open' : 'closed'}`}
        isOpen={dialog === 'note'}
        title="Internal note"
        lead="Only platform admins see this note. Leave it empty to remove it."
        submitLabel="Save note"
        onClose={() => setDialog(null)}
        validate={() => {
          const isValid = note.trim().length <= ADMIN_NOTE_MAX;
          setNoteError(isValid ? null : `Keep the note under ${ADMIN_NOTE_MAX} characters.`);
          return isValid;
        }}
        onSubmit={async (reason) => {
          await action.mutateAsync({ action: 'note', note: note.trim(), reason });
          showToast({ body: 'Note saved.' });
        }}
      >
        <TextArea
          label="Note"
          value={note}
          onChange={(value) => setNote(value)}
          rows={5}
          status={noteError ? { type: 'error', message: noteError } : undefined}
        />
      </ReasonDialog>
    </>
  );
}
