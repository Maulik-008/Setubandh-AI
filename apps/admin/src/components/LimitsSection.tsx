import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { DateInput } from '@astryxdesign/core/DateInput';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  LIMIT_KEYS,
  LIMIT_LABELS,
  LIMIT_MAX,
  type AdminTenantDetail,
  type AdminTenantLimit,
  type LimitKey,
} from '@setubandh/shared';
import { useState, type ComponentProps } from 'react';
import { useSetLimits } from '../api/admin';
import { useAdminCan } from '../auth/AdminSession';
import { endOfDay, formatDate, formatNumber, today } from './format';
import { ReasonDialog } from './ReasonDialog';
import { ScrollableTable } from './ScrollableTable';

type Drafts = Record<LimitKey, string>;
type Day = NonNullable<ComponentProps<typeof DateInput>['value']>;

const draftsOf = (limits: AdminTenantLimit[]): Drafts =>
  Object.fromEntries(
    LIMIT_KEYS.map((key) => {
      const override = limits.find((l) => l.key === key)?.override;
      return [key, override ? String(override.value) : ''];
    }),
  ) as Drafts;

/** A field's value: null is "use the plan"; a string is the error to show. */
function parse(draft: string): number | null | string {
  const text = draft.trim();
  if (text === '') return null;
  if (!/^\d+$/.test(text)) return 'Enter a whole number, or leave it empty to use the plan.';
  const value = Number(text);
  return value > LIMIT_MAX ? `Use ${formatNumber(LIMIT_MAX)} or less.` : value;
}

/**
 * Tenant detail › Limits (M1-31): plan value, the override with its reason and expiry, and the
 * value that applies. Edit sets or clears overrides with an optional end date and a reason.
 */
export function LimitsSection({ tenant }: { tenant: AdminTenantDetail }) {
  const canEdit = useAdminCan('tenants.limits');
  const setLimits = useSetLimits(tenant.id);
  const showToast = useToast();
  const [isOpen, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<Drafts>(() => draftsOf(tenant.limits));
  const [errors, setErrors] = useState<Partial<Record<LimitKey | 'form', string>>>({});
  const [expiry, setExpiry] = useState<Day | undefined>(undefined);

  const open = () => {
    setDrafts(draftsOf(tenant.limits));
    setErrors({});
    setExpiry(undefined);
    setOpen(true);
  };

  const changes = () => {
    const next: Partial<Record<LimitKey, number | null>> = {};
    const found: Partial<Record<LimitKey | 'form', string>> = {};
    for (const key of LIMIT_KEYS) {
      const value = parse(drafts[key]);
      if (typeof value === 'string') found[key] = value;
      else if (value !== null || tenant.limits.find((l) => l.key === key)?.override)
        next[key] = value;
    }
    if (Object.keys(found).length === 0 && Object.keys(next).length === 0)
      found.form = 'Enter at least one limit to override the plan.';
    return { next, found };
  };

  return (
    <>
      <span className="flex flex-wrap items-center justify-between gap-3">
        <Text color="secondary">
          The plan sets each limit; an override replaces it for this workspace until it ends.
        </Text>
        {canEdit ? <Button label="Edit limits" onClick={open} /> : null}
      </span>
      <ScrollableTable label="Limits table">
        <Table<AdminTenantLimit>
          density="compact"
          data={tenant.limits}
          idKey="key"
          columns={[
            {
              key: 'key',
              header: 'Limit',
              renderCell: (l) => <Text size="sm">{LIMIT_LABELS[l.key]}</Text>,
            },
            {
              key: 'plan',
              header: 'Plan',
              renderCell: (l) => <Text size="sm">{formatNumber(l.plan)}</Text>,
            },
            {
              key: 'override',
              header: 'Override',
              renderCell: (l) =>
                l.override ? (
                  <span className="flex flex-col">
                    <Text size="sm">{formatNumber(l.override.value)}</Text>
                    <Text size="sm" color="secondary">
                      {l.override.reason}
                    </Text>
                    <Text size="sm" color="secondary">
                      {l.override.expiresAt
                        ? `Ends ${formatDate(l.override.expiresAt)}`
                        : 'No end date'}
                    </Text>
                  </span>
                ) : (
                  <Text size="sm" color="secondary">
                    None
                  </Text>
                ),
            },
            {
              key: 'effective',
              header: 'Applies',
              renderCell: (l) => <Text size="sm">{formatNumber(l.effective)}</Text>,
            },
          ]}
        />
      </ScrollableTable>

      <ReasonDialog
        key={isOpen ? 'limits-open' : 'limits-closed'}
        isOpen={isOpen}
        title="Edit limits"
        lead="Leave a field empty to use the plan value. The change applies within a minute."
        submitLabel="Save limits"
        onClose={() => setOpen(false)}
        validate={() => {
          const { found } = changes();
          setErrors(found);
          return Object.keys(found).length === 0;
        }}
        onSubmit={async (reason) => {
          await setLimits.mutateAsync({
            limits: changes().next,
            expiresAt: expiry ? endOfDay(expiry) : null,
            reason,
          });
          showToast({ body: `Limits saved for ${tenant.name}.` });
        }}
      >
        {errors.form ? (
          <div role="alert">
            <Banner status="error" title={errors.form} />
          </div>
        ) : null}
        <span className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {tenant.limits.map((l) => (
            <TextInput
              key={l.key}
              label={LIMIT_LABELS[l.key]}
              description={`Plan: ${formatNumber(l.plan)}`}
              value={drafts[l.key]}
              onChange={(value) => setDrafts((d) => ({ ...d, [l.key]: value }))}
              inputMode="numeric"
              isOptional
              width="100%"
              status={errors[l.key] ? { type: 'error', message: errors[l.key] } : undefined}
            />
          ))}
        </span>
        <DateInput
          label="Overrides end"
          description="They stop at the end of this day. Empty means until changed."
          value={expiry}
          onChange={setExpiry}
          min={today() as Day}
          hasClear
          isOptional
          width="100%"
        />
      </ReasonDialog>
    </>
  );
}
