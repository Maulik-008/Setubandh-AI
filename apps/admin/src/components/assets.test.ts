import { describe, expect, it } from 'vitest';
import { eventState, eventTone, withoutTenant } from './assets';

describe('webhook event state', () => {
  const at = '2026-12-22T05:00:00.000Z';

  it.each([
    ['nobody owns it', { tenantId: null, processedAt: at, error: 'unrouted' }, 'Unrouted'],
    ['not looked at yet', { tenantId: null, processedAt: null, error: null }, 'Unrouted'],
    ['shared by several workspaces', { tenantId: null, processedAt: at, error: null }, 'Processed'],
    ['waiting', { tenantId: 't', processedAt: null, error: null }, 'Waiting'],
    [
      'done with a remark',
      { tenantId: 't', processedAt: at, error: 'status_target_missing' },
      'Processed with status target missing',
    ],
  ])('%s', (_name, row, state) => {
    expect(eventState(row as never)).toBe(state);
  });

  it('names a shared delivery in the tenant column and shows it as fine', () => {
    const shared = { tenantId: null, processedAt: at, error: null };
    expect(withoutTenant(shared)).toBe('Several tenants');
    expect(eventTone(shared)).toBe('success');
    expect(withoutTenant({ ...shared, error: 'unrouted' })).toBe('No tenant');
  });
});
