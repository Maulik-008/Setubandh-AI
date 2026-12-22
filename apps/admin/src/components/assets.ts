import type { AdminWebhookRow } from '@setubandh/shared';
import type { StatusPillTone } from '@setubandh/ui';

const LABEL: Record<string, string> = {
  wa_phone_number: 'Phone',
  wa_business_account: 'WABA',
  fb_page: 'Page',
  ig_account: 'Instagram',
};

/** "Phone 1234, WABA 99": the Meta assets a delivery carried. */
export function describeAssets(ids: AdminWebhookRow['externalIds']): string {
  const parts = Object.entries(ids).flatMap(([type, values]) =>
    (values ?? []).map((v) => `${LABEL[type] ?? type} ${v}`),
  );
  return parts.length > 0 ? parts.join(', ') : 'No asset ids';
}

type EventRow = Pick<AdminWebhookRow, 'processedAt' | 'error' | 'tenantId'>;

/** A processed delivery without a tenant of its own was shared out over several workspaces. */
const isUnrouted = (row: EventRow) =>
  row.tenantId === null && (row.processedAt === null || row.error === 'unrouted');

/** What stands in the tenant column of an event that names no tenant. */
export const withoutTenant = (row: EventRow) => (isUnrouted(row) ? 'No tenant' : 'Several tenants');

/** Processed, failed or waiting, in words. */
export function eventState(row: EventRow) {
  if (isUnrouted(row)) return 'Unrouted';
  if (!row.processedAt) return 'Waiting';
  return row.error ? `Processed with ${row.error.replace(/_/g, ' ')}` : 'Processed';
}

/** The pill tone that goes with `eventState`. */
export function eventTone(row: EventRow): StatusPillTone {
  if (isUnrouted(row)) return 'neutral';
  if (!row.processedAt) return 'info';
  return row.error ? 'warning' : 'success';
}
