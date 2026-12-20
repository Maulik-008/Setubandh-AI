import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import type { TenantStatus as Status } from '@setubandh/shared';
import { humanize } from './format';

const DOT: Record<Status, StatusDotVariant> = {
  trialing: 'accent',
  active: 'success',
  past_due: 'warning',
  expired: 'neutral',
  suspended: 'error',
  cancelled: 'neutral',
  pending_deletion: 'warning',
  deleted: 'neutral',
};

/** A dot always paired with its word: status is never colour alone. */
export function TenantStatus({ status }: { status: Status }) {
  return (
    <span className="inline-flex items-center gap-2">
      <StatusDot variant={DOT[status]} label={humanize(status)} />
      <Text size="sm">{humanize(status)}</Text>
    </span>
  );
}
