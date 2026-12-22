import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { DateInput } from '@astryxdesign/core/DateInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  adminCreateInviteCodeRequestSchema,
  type AdminCreatedInviteCode,
  type AdminInviteCode,
  type InviteCodeState,
  type SignupMode,
} from '@setubandh/shared';
import { CopyButton, StatusPill, type StatusPillTone } from '@setubandh/ui';
import { Ticket } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  useInviteCodeActions,
  useInviteCodes,
  useSetSignupMode,
  useSignupSettings,
} from '../api/admin';
import { errorMessage } from '../api/client';
import { endOfDay, formatDate, formatDateTime, today } from '../components/format';
import { ListState } from '../components/ListState';
import { LoadMore } from '../components/LoadMore';
import { PageHeader } from '../components/PageHeader';
import { ReasonDialog } from '../components/ReasonDialog';
import { ScrollableTable } from '../components/ScrollableTable';
import { usePageTitle } from '../components/usePageTitle';

type Day = NonNullable<ComponentProps<typeof DateInput>['value']>;

const MODES: Record<SignupMode, { label: string; lead: string; now: string }> = {
  open: {
    label: 'Open',
    lead: 'Anyone with the link can create a workspace.',
    now: 'signup is open',
  },
  invite_code: {
    label: 'Invite code',
    lead: 'A new workspace needs an invite code. Invitations to an existing workspace still work.',
    now: 'signup needs an invite code',
  },
};

const STATE: Record<InviteCodeState, { label: string; tone: StatusPillTone }> = {
  active: { label: 'Active', tone: 'success' },
  used_up: { label: 'Used up', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Revoked', tone: 'error' },
};

function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card padding={5}>
      <section aria-label={title} className="flex flex-col gap-4">
        <span className="flex flex-wrap items-center justify-between gap-3">
          <Heading level={2}>{title}</Heading>
          {actions}
        </span>
        {children}
      </section>
    </Card>
  );
}

/** Signup mode and invite codes for the private beta (M1-31, plan §4.1). */
export function SignupPage() {
  usePageTitle('Signup');
  return (
    <>
      <PageHeader
        title="Signup"
        lead="Who can create a workspace during the beta, and the invite codes handed out."
      />
      <ModeSection />
      <InviteCodesSection />
    </>
  );
}

function ModeSection() {
  const settings = useSignupSettings();
  const setMode = useSetSignupMode();
  const showToast = useToast();
  const [isOpen, setOpen] = useState(false);
  const [choice, setChoice] = useState<SignupMode>('invite_code');
  const [choiceError, setChoiceError] = useState<string | null>(null);

  if (settings.isPending) {
    return (
      <span role="status" aria-label="Loading">
        <Skeleton height={120} />
      </span>
    );
  }
  if (settings.isLoadingError) {
    return (
      <Banner
        status="error"
        title={errorMessage(settings.error)}
        endContent={<Button label="Try again" onClick={() => void settings.refetch()} />}
      />
    );
  }
  const current = settings.data.mode;
  return (
    <>
      <Section
        title="Signup mode"
        actions={
          <Button
            label="Change mode"
            onClick={() => {
              setChoice(current === 'open' ? 'invite_code' : 'open');
              setChoiceError(null);
              setOpen(true);
            }}
          />
        }
      >
        <span className="flex flex-col gap-1">
          <Text weight="semibold">{MODES[current].label}</Text>
          <Text color="secondary">{MODES[current].lead}</Text>
          <Text size="sm" color="secondary">
            {settings.data.updatedAt
              ? `Last changed ${formatDateTime(settings.data.updatedAt)}`
              : 'Not changed by an admin yet.'}
          </Text>
        </span>
      </Section>
      <ReasonDialog
        key={isOpen ? 'mode-open' : 'mode-closed'}
        isOpen={isOpen}
        title="Change signup mode"
        lead="The new mode applies to the next signup."
        submitLabel="Save mode"
        onClose={() => setOpen(false)}
        validate={() => {
          const isChanged = choice !== current;
          setChoiceError(
            isChanged
              ? null
              : `Already set: ${MODES[current].now}. Pick the other mode to change it.`,
          );
          return isChanged;
        }}
        onSubmit={async (reason) => {
          await setMode.mutateAsync({ mode: choice, reason });
          showToast({ body: `Saved: ${MODES[choice].now}.` });
        }}
      >
        <RadioList
          label="Mode"
          value={choice}
          onChange={(value) => setChoice(value as SignupMode)}
          status={choiceError ? { type: 'error', message: choiceError } : undefined}
        >
          {(Object.keys(MODES) as SignupMode[]).map((mode) => (
            <RadioListItem
              key={mode}
              value={mode}
              label={MODES[mode].label}
              description={MODES[mode].lead}
            />
          ))}
        </RadioList>
      </ReasonDialog>
    </>
  );
}

function InviteCodesSection() {
  const codes = useInviteCodes();
  const { create, revoke } = useInviteCodeActions();
  const showToast = useToast();
  const [dialog, setDialog] = useState<'create' | AdminInviteCode | null>(null);
  const [created, setCreated] = useState<AdminCreatedInviteCode | null>(null);
  const [label, setLabel] = useState('');
  const [uses, setUses] = useState('1');
  const [expiry, setExpiry] = useState<Day | undefined>(undefined);
  const [errors, setErrors] = useState<{ label?: string; maxUses?: string }>({});
  const rows = codes.data?.pages.flatMap((p) => p.items) ?? [];

  const draft = () => ({
    label,
    maxUses: /^\d+$/.test(uses.trim()) ? Number(uses.trim()) : Number.NaN,
    expiresAt: expiry ? endOfDay(expiry) : null,
  });

  const openCreate = () => {
    setLabel('');
    setUses('1');
    setExpiry(undefined);
    setErrors({});
    setDialog('create');
  };

  const revoking = dialog !== null && dialog !== 'create' ? dialog : null;

  return (
    <>
      <Section
        title="Invite codes"
        actions={<Button variant="primary" label="Create code" onClick={openCreate} />}
      >
        <ListState
          query={codes}
          isEmpty={rows.length === 0}
          emptyIcon={Ticket}
          emptyTitle="No invite codes yet"
          emptyLead="Create a code for each pilot so you can see who used it and revoke it."
        >
          <ScrollableTable label="Invite codes table">
            <Table<AdminInviteCode>
              density="compact"
              data={rows}
              idKey="id"
              columns={[
                {
                  key: 'code',
                  header: 'Code',
                  renderCell: (c) => (
                    <span className="font-mono text-sm" aria-label={`Ends in ${c.hint}`}>
                      …{c.hint}
                    </span>
                  ),
                },
                {
                  key: 'label',
                  header: 'For',
                  renderCell: (c) => <Text size="sm">{c.label}</Text>,
                },
                {
                  key: 'uses',
                  header: 'Used',
                  renderCell: (c) => (
                    <Text size="sm">
                      {c.usedCount} of {c.maxUses}
                    </Text>
                  ),
                },
                {
                  key: 'state',
                  header: 'State',
                  renderCell: (c) => (
                    <StatusPill tone={STATE[c.state].tone}>{STATE[c.state].label}</StatusPill>
                  ),
                },
                {
                  key: 'expires',
                  header: 'Ends',
                  renderCell: (c) => (
                    <Text size="sm">{c.expiresAt ? formatDate(c.expiresAt) : 'No end date'}</Text>
                  ),
                },
                {
                  key: 'created',
                  header: 'Created',
                  renderCell: (c) => <Text size="sm">{formatDate(c.createdAt)}</Text>,
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  renderCell: (c) =>
                    c.state === 'active' ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        label="Revoke"
                        aria-label={`Revoke the code for ${c.label}`}
                        onClick={() => setDialog(c)}
                      />
                    ) : null,
                },
              ]}
            />
          </ScrollableTable>
          <LoadMore
            hasMore={codes.hasNextPage}
            isLoading={codes.isFetchingNextPage}
            onLoad={() => void codes.fetchNextPage()}
          />
        </ListState>
      </Section>

      <ReasonDialog
        key={dialog === 'create' ? 'create-open' : 'create-closed'}
        isOpen={dialog === 'create'}
        title="Create invite code"
        lead="The code is shown once, right after you create it."
        submitLabel="Create code"
        onClose={() => setDialog(null)}
        validate={() => {
          const parsed = adminCreateInviteCodeRequestSchema
            .omit({ reason: true })
            .safeParse(draft());
          const found: { label?: string; maxUses?: string } = {};
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              const field = issue.path[0];
              if (field === 'label' || field === 'maxUses') found[field] ??= issue.message;
            }
          }
          setErrors(found);
          return parsed.success;
        }}
        onSubmit={async (reason) => {
          const result = await create.mutateAsync({ ...draft(), reason });
          setCreated(result);
        }}
      >
        <TextInput
          label="For"
          description="Who the code is for, for example the pilot's business name."
          value={label}
          onChange={setLabel}
          isRequired
          width="100%"
          status={errors.label ? { type: 'error', message: errors.label } : undefined}
        />
        <TextInput
          label="Uses"
          description="How many workspaces the code can create."
          value={uses}
          onChange={setUses}
          inputMode="numeric"
          isRequired
          width="100%"
          status={errors.maxUses ? { type: 'error', message: errors.maxUses } : undefined}
        />
        <DateInput
          label="Ends"
          description="The code stops working at the end of this day."
          value={expiry}
          onChange={setExpiry}
          min={today() as Day}
          hasClear
          isOptional
          width="100%"
        />
      </ReasonDialog>

      <ReasonDialog
        key={revoking ? `revoke-${revoking.id}` : 'revoke-closed'}
        isOpen={revoking !== null}
        title={revoking ? `Revoke the code for ${revoking.label}?` : 'Revoke code?'}
        lead="Nobody can sign up with it after this. Workspaces already created keep working."
        submitLabel="Revoke"
        isDestructive
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          if (!revoking) return;
          await revoke.mutateAsync({ id: revoking.id, reason });
          showToast({ body: `The code for ${revoking.label} is revoked.` });
        }}
      />

      <CreatedCodeDialog created={created} onClose={() => setCreated(null)} />
    </>
  );
}

const usesLine = (code: AdminInviteCode) =>
  `${code.maxUses} ${code.maxUses === 1 ? 'use' : 'uses'}. ${
    code.expiresAt ? `Ends ${formatDate(code.expiresAt)}.` : 'No end date.'
  }`;

/** The plain code, shown once: the server keeps only its hash. */
function CreatedCodeDialog({
  created,
  onClose,
}: {
  created: AdminCreatedInviteCode | null;
  onClose: () => void;
}) {
  const showToast = useToast();
  return (
    <Dialog
      isOpen={created !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      width={480}
    >
      <DialogHeader
        title="Invite code created"
        subtitle={
          created
            ? `For ${created.inviteCode.label}. Copy it now: it is not shown again.`
            : undefined
        }
        onOpenChange={(open) => (open ? undefined : onClose())}
      />
      <span className="mt-5 flex flex-col gap-4">
        <Card padding={4}>
          <Text>
            <span className="font-mono text-lg tracking-wider" data-testid="created-code">
              {created?.code}
            </span>
          </Text>
        </Card>
        <Text size="sm" color="secondary">
          {created ? usesLine(created.inviteCode) : null}
        </Text>
        <span className="flex flex-wrap justify-end gap-2">
          <Button label="Done" onClick={onClose} />
          <CopyButton
            variant="primary"
            text={created?.code ?? ''}
            label="Copy code"
            copiedLabel="Copied"
            announce="Code copied"
            onFail={() =>
              showToast({
                body: 'The code could not be copied. Select it and copy it by hand.',
                type: 'error',
              })
            }
          />
        </span>
      </span>
    </Dialog>
  );
}
