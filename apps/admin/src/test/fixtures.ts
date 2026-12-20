import {
  ADMIN_ROLE_PERMISSIONS,
  type AdminAuditEntry,
  type AdminChannelHealth,
  type AdminRole,
  type AdminTenantDetail,
  type AdminTenantRow,
  type AdminWebhookDetail,
} from '@setubandh/shared';

export const TENANT_ID = '01936f9e-0000-7000-8000-000000000001';
export const TENANT_B = '01936f9e-0000-7000-8000-000000000002';
export const EVENT_ID = '01936f9e-0000-7000-8000-0000000000e1';
export const CHANNEL_ID = '01936f9e-0000-7000-8000-0000000000c1';

export const adminSession = (role: AdminRole = 'super_admin') => ({
  accessToken: 'admin-access-1',
  admin: {
    id: '01936f9e-0000-7000-8000-0000000000a1',
    email: 'ops@setubandh.test',
    name: 'Ops Admin',
    role,
    permissions: [...ADMIN_ROLE_PERMISSIONS[role]],
  },
});

export const TENANT_ROWS: AdminTenantRow[] = [
  {
    id: TENANT_ID,
    name: 'Kesari Threads',
    slug: 'kesari-threads',
    status: 'active',
    createdAt: '2026-12-01T10:00:00.000Z',
    ownerEmail: 'owner@kesari.test',
    members: 4,
    channels: 2,
    messagesLast7Days: 1280,
    lastActiveAt: '2026-12-19T09:30:00.000Z',
  },
  {
    id: TENANT_B,
    name: 'Indigo Home',
    slug: 'indigo-home',
    status: 'trialing',
    createdAt: '2026-11-20T10:00:00.000Z',
    ownerEmail: 'owner@indigo.test',
    members: 1,
    channels: 0,
    messagesLast7Days: 0,
    lastActiveAt: null,
  },
];

export const CHANNEL = {
  id: CHANNEL_ID,
  type: 'whatsapp' as const,
  name: 'Kesari WhatsApp',
  status: 'needs_attention' as const,
  displayNumber: '+91 90000 00001',
  verifiedName: 'Kesari',
  quality: 'YELLOW' as const,
  tier: 'TIER_1K',
  username: null,
  connectedAt: '2026-12-01T10:00:00.000Z',
  statusReason: 'token_invalid' as const,
  lastWebhookAt: '2026-12-19T09:30:00.000Z',
  tokenExpiresAt: '2026-12-22T00:00:00.000Z',
  checkedAt: '2026-12-19T03:00:00.000Z',
};

export const AUDIT_ENTRY: AdminAuditEntry = {
  id: '01936f9e-0000-7000-8000-0000000000d1',
  adminId: '01936f9e-0000-7000-8000-0000000000a1',
  adminEmail: 'ops@setubandh.test',
  tenantId: TENANT_ID,
  tenantName: 'Kesari Threads',
  action: 'tenant.note',
  targetType: 'tenant',
  targetId: TENANT_ID,
  before: { note: null },
  after: { note: 'Pilot customer' },
  reason: 'Onboarding call',
  createdAt: '2026-12-18T12:00:00.000Z',
};

export const tenantDetail = (overrides: Partial<AdminTenantDetail> = {}): AdminTenantDetail => ({
  id: TENANT_ID,
  name: 'Kesari Threads',
  slug: 'kesari-threads',
  status: 'active',
  country: 'IN',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  createdAt: '2026-12-01T10:00:00.000Z',
  internalNote: null,
  members: [
    {
      membershipId: '01936f9e-0000-7000-8000-0000000000b1',
      name: 'Meera Owner',
      email: 'owner@kesari.test',
      role: 'owner',
      status: 'active',
    },
  ],
  channels: [CHANNEL],
  recentActions: [AUDIT_ENTRY],
  limits: [
    { key: 'members', plan: 5, override: null, effective: 5 },
    {
      key: 'whatsapp',
      plan: 1,
      override: { value: 2, reason: 'Two stores', expiresAt: '2027-03-01T00:00:00.000Z' },
      effective: 2,
    },
    { key: 'messenger', plan: 2, override: null, effective: 2 },
    { key: 'instagram', plan: 2, override: null, effective: 2 },
    { key: 'historyMonths', plan: 12, override: null, effective: 12 },
  ],
  ...overrides,
});

export const WEBHOOK: AdminWebhookDetail = {
  id: EVENT_ID,
  createdAt: '2026-12-19T09:30:00.000Z',
  tenantId: null,
  tenantName: null,
  externalIds: { wa_phone_number: ['109876543210'] },
  processedAt: '2026-12-19T09:30:01.000Z',
  error: 'unrouted',
  payload: { object: 'whatsapp_business_account', entry: [{ id: '42' }] },
};

export const CHANNEL_HEALTH: AdminChannelHealth = {
  items: [
    {
      tenantId: TENANT_ID,
      tenantName: 'Kesari Threads',
      channelId: CHANNEL_ID,
      type: 'whatsapp',
      name: 'Kesari WhatsApp',
      issues: ['needs_attention', 'token_expiring', 'quality_low'],
      channel: CHANNEL,
    },
  ],
};
