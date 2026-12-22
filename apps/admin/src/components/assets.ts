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

/** Processed, failed or waiting, in words. */
export function eventState(row: Pick<AdminWebhookRow, 'processedAt' | 'error' | 'tenantId'>) {
  if (row.tenantId === null) return 'Unrouted';
  if (!row.processedAt) return 'Waiting';
  return row.error ? `Processed with ${row.error.replace(/_/g, ' ')}` : 'Processed';
}

/** The pill tone that goes with `eventState`. */
export function eventTone(
  row: Pick<AdminWebhookRow, 'processedAt' | 'error' | 'tenantId'>,
): StatusPillTone {
  if (row.tenantId === null) return 'neutral';
  if (!row.processedAt) return 'info';
  return row.error ? 'warning' : 'success';
}
