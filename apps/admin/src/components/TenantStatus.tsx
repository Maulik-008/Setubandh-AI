import type { TenantStatus as Status } from '@setubandh/shared';
import { StatusPill, type StatusPillTone } from '@setubandh/ui';
import { humanize } from './format';

const TONE: Record<Status, StatusPillTone> = {
  trialing: 'info',
  active: 'success',
  past_due: 'warning',
  expired: 'neutral',
  suspended: 'error',
  cancelled: 'neutral',
  pending_deletion: 'warning',
  deleted: 'neutral',
};

/** A workspace's status in words, in its tone: never colour alone. */
export function TenantStatus({ status }: { status: Status }) {
  return <StatusPill tone={TONE[status]}>{humanize(status)}</StatusPill>;
}
