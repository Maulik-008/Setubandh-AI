import { CHANNEL_TYPES, channelResponseSchema } from './channels';
import { MEMBERSHIP_ROLES, MEMBERSHIP_STATUSES, TENANT_STATUSES } from './enums';
import { PASSWORD_MAX_LENGTH } from './auth';
import { CHANNEL_ROUTE_TYPES } from './meta';
import { LIMIT_KEYS, LIMIT_MAX, SIGNUP_MODES } from './limits';
import { z } from './zod';

// Admin lite (M1-30; plan §4.6, requirements §6.3, FR-ADM-02..04, 09, 10, 17, 18 subsets).
// The platform realm: never mixed with tenant contracts.

export const ADMIN_ROLES = ['super_admin', 'support', 'finance'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
export const ADMIN_STATUSES = ['active', 'disabled'] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];

/** What Admin lite can do; each `/admin` route declares one (requirements §6.3). */
export const ADMIN_PERMISSIONS = [
  'tenants.view',
  'tenants.suspend',
  'tenants.note',
  'webhooks.view',
  'webhooks.replay',
  'channels.view',
  'audit.view',
  // M1-31
  'tenants.limits',
  'signup.manage',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const ALL: readonly AdminPermission[] = ADMIN_PERMISSIONS;
/** Requirements §6.3: Support views and replays nothing; Finance views tenants and the audit log. */
export const ADMIN_ROLE_PERMISSIONS: Readonly<Record<AdminRole, readonly AdminPermission[]>> = {
  super_admin: ALL,
  support: ['tenants.view', 'tenants.note', 'webhooks.view', 'channels.view', 'audit.view'],
  finance: ['tenants.view', 'audit.view'],
};

export const adminCan = (role: AdminRole, permission: AdminPermission): boolean =>
  ADMIN_ROLE_PERMISSIONS[role].includes(permission);

// --- Auth ---------------------------------------------------------------------------------------

/** Admin access tokens live 15 minutes; a session is capped at 12 hours from sign-in. */
export const ADMIN_SESSION_HOURS = 12;

export const adminLoginRequestSchema = z
  .object({
    email: z.email().max(254).toLowerCase().trim(),
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    /** Always required: there is no admin sign-in without TOTP (FR-ADM-17). */
    code: z.string().regex(/^\d{6}$/, { error: 'Enter the 6-digit code from your app.' }),
  })
  .strict()
  .openapi('AdminLoginRequest');
export type AdminLoginRequest = z.infer<typeof adminLoginRequestSchema>;

export const adminProfileSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    name: z.string(),
    role: z.enum(ADMIN_ROLES),
    permissions: z.array(z.enum(ADMIN_PERMISSIONS)),
  })
  .openapi('AdminProfile');
export type AdminProfile = z.infer<typeof adminProfileSchema>;

export const adminSessionResponseSchema = z
  .object({ accessToken: z.string(), admin: adminProfileSchema })
  .openapi('AdminSession');
export type AdminSessionResponse = z.infer<typeof adminSessionResponseSchema>;

const metaAssetIdsSchema = z.partialRecord(z.enum(CHANNEL_ROUTE_TYPES), z.array(z.string()));

// --- Shared bits -------------------------------------------------------------------------------

/** Every change an admin makes carries a reason, kept in the platform audit log. */
export const adminReasonSchema = z
  .string()
  .trim()
  .min(3, { error: 'Say why, in a few words.' })
  .max(500, { error: 'Keep the reason under 500 characters.' });

export const ADMIN_PAGE_SIZE = 50;
const cursor = z.string().max(200).optional();
export const adminIdParamsSchema = z.object({ id: z.uuid() }).strict();

// --- Tenants ------------------------------------------------------------------------------------

export const adminTenantListQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    status: z.enum(TENANT_STATUSES).optional(),
    cursor,
  })
  .strict();
export type AdminTenantListQuery = z.infer<typeof adminTenantListQuerySchema>;

export const adminTenantRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(TENANT_STATUSES),
  createdAt: z.iso.datetime(),
  ownerEmail: z.string().nullable(),
  members: z.number().int(),
  channels: z.number().int(),
  messagesLast7Days: z.number().int(),
  /** The newest message in the workspace; null before the first one. */
  lastActiveAt: z.iso.datetime().nullable(),
});
export type AdminTenantRow = z.infer<typeof adminTenantRowSchema>;

export const adminTenantListSchema = z
  .object({ items: z.array(adminTenantRowSchema), nextCursor: z.string().nullable() })
  .openapi('AdminTenantList');
export type AdminTenantList = z.infer<typeof adminTenantListSchema>;

export const adminAuditEntrySchema = z
  .object({
    id: z.uuid(),
    adminId: z.uuid(),
    adminEmail: z.string().nullable(),
    tenantId: z.uuid().nullable(),
    tenantName: z.string().nullable(),
    action: z.string(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    before: z.record(z.string(), z.unknown()).nullable(),
    after: z.record(z.string(), z.unknown()).nullable(),
    reason: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi('AdminAuditEntry');
export type AdminAuditEntry = z.infer<typeof adminAuditEntrySchema>;

// --- Limits (M1-31) ----------------------------------------------------------------------------

export const adminLimitOverrideSchema = z.object({
  value: z.number().int(),
  reason: z.string(),
  expiresAt: z.iso.datetime().nullable(),
});
export const adminTenantLimitSchema = z.object({
  key: z.enum(LIMIT_KEYS),
  plan: z.number().int(),
  override: adminLimitOverrideSchema.nullable(),
  effective: z.number().int(),
});
export type AdminTenantLimit = z.infer<typeof adminTenantLimitSchema>;
export const adminTenantLimitsSchema = z.array(adminTenantLimitSchema).openapi('AdminTenantLimits');

const limitValue = z
  .number({ error: 'Enter a whole number.' })
  .int({ error: 'Enter a whole number.' })
  .min(0, { error: 'Use 0 or more.' })
  .max(LIMIT_MAX, { error: `Use ${LIMIT_MAX} or less.` });

/** Set or clear overrides: a number overrides the plan, null goes back to the plan value. */
export const adminSetLimitsRequestSchema = z
  .object({
    limits: z
      .partialRecord(z.enum(LIMIT_KEYS), limitValue.nullable())
      .refine((v) => Object.keys(v).length > 0, { error: 'Change at least one limit.' }),
    /** When the overrides stop applying; null or absent means they last until changed. */
    expiresAt: z.iso.datetime().nullable().optional(),
    reason: adminReasonSchema,
  })
  .strict();
export type AdminSetLimitsRequest = z.infer<typeof adminSetLimitsRequestSchema>;

export const adminTenantDetailSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(TENANT_STATUSES),
    country: z.string(),
    currency: z.string(),
    timezone: z.string(),
    createdAt: z.iso.datetime(),
    internalNote: z.string().nullable(),
    members: z.array(
      z.object({
        membershipId: z.uuid(),
        name: z.string(),
        email: z.string(),
        role: z.enum(MEMBERSHIP_ROLES),
        status: z.enum(MEMBERSHIP_STATUSES),
      }),
    ),
    channels: z.array(channelResponseSchema),
    recentActions: z.array(adminAuditEntrySchema),
    limits: adminTenantLimitsSchema,
  })
  .openapi('AdminTenantDetail');
export type AdminTenantDetail = z.infer<typeof adminTenantDetailSchema>;

export const adminSuspendRequestSchema = z.object({ reason: adminReasonSchema }).strict();
export type AdminSuspendRequest = z.infer<typeof adminSuspendRequestSchema>;

export const ADMIN_NOTE_MAX = 2000;
export const adminNoteRequestSchema = z
  .object({ note: z.string().trim().max(ADMIN_NOTE_MAX), reason: adminReasonSchema })
  .strict();
export type AdminNoteRequest = z.infer<typeof adminNoteRequestSchema>;

// --- Webhooks -----------------------------------------------------------------------------------

/** A replayed range may cover at most this many events. */
export const ADMIN_REPLAY_MAX = 500;

export const adminWebhookListQuerySchema = z
  .object({
    tenantId: z.uuid().optional(),
    /** Only events that matched no workspace. */
    unrouted: z.enum(['true', 'false']).optional(),
    /** One Meta asset id (phone number id, Page id, ...). */
    assetId: z
      .string()
      .regex(/^\d{1,30}$/)
      .optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    cursor,
  })
  .strict();
export type AdminWebhookListQuery = z.infer<typeof adminWebhookListQuerySchema>;

export const adminWebhookRowSchema = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  tenantId: z.uuid().nullable(),
  tenantName: z.string().nullable(),
  externalIds: metaAssetIdsSchema,
  processedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
});
export type AdminWebhookRow = z.infer<typeof adminWebhookRowSchema>;

export const adminWebhookListSchema = z
  .object({ items: z.array(adminWebhookRowSchema), nextCursor: z.string().nullable() })
  .openapi('AdminWebhookList');
export type AdminWebhookList = z.infer<typeof adminWebhookListSchema>;

export const adminWebhookDetailSchema = adminWebhookRowSchema
  .extend({ payload: z.unknown() })
  .openapi('AdminWebhookDetail');
export type AdminWebhookDetail = z.infer<typeof adminWebhookDetailSchema>;

export const adminReplayRequestSchema = z
  .union([
    z.object({ ids: z.array(z.uuid()).min(1).max(100), reason: adminReasonSchema }).strict(),
    z
      .object({
        from: z.iso.datetime(),
        to: z.iso.datetime(),
        tenantId: z.uuid().optional(),
        reason: adminReasonSchema,
      })
      .strict()
      .refine((v) => Date.parse(v.from) < Date.parse(v.to), {
        path: ['to'],
        message: 'The end must be after the start.',
      }),
  ])
  .openapi('AdminReplayRequest');
export type AdminReplayRequest = z.infer<typeof adminReplayRequestSchema>;

export const adminReplayResponseSchema = z.object({ queued: z.number().int() });
export type AdminReplayResponse = z.infer<typeof adminReplayResponseSchema>;

// --- Channel health -----------------------------------------------------------------------------

export const ADMIN_CHANNEL_ISSUES = [
  'needs_attention',
  'disconnected',
  'token_expiring',
  'quality_low',
] as const;
export type AdminChannelIssue = (typeof ADMIN_CHANNEL_ISSUES)[number];

/** Tokens that expire within this many days are listed. */
export const ADMIN_TOKEN_WARNING_DAYS = 7;

export const adminChannelHealthSchema = z
  .object({
    items: z.array(
      z.object({
        tenantId: z.uuid(),
        tenantName: z.string(),
        channelId: z.uuid(),
        type: z.enum(CHANNEL_TYPES),
        name: z.string(),
        issues: z.array(z.enum(ADMIN_CHANNEL_ISSUES)).min(1),
        channel: channelResponseSchema,
      }),
    ),
  })
  .openapi('AdminChannelHealth');
export type AdminChannelHealth = z.infer<typeof adminChannelHealthSchema>;

// --- Audit --------------------------------------------------------------------------------------

export const adminAuditQuerySchema = z
  .object({ tenantId: z.uuid().optional(), action: z.string().max(60).optional(), cursor })
  .strict();
export type AdminAuditQuery = z.infer<typeof adminAuditQuerySchema>;

export const adminAuditListSchema = z
  .object({ items: z.array(adminAuditEntrySchema), nextCursor: z.string().nullable() })
  .openapi('AdminAuditList');
export type AdminAuditList = z.infer<typeof adminAuditListSchema>;

// --- Signup mode and invite codes (M1-31) -------------------------------------------------------

export const adminSignupSettingsSchema = z
  .object({ mode: z.enum(SIGNUP_MODES), updatedAt: z.iso.datetime().nullable() })
  .openapi('AdminSignupSettings');
export type AdminSignupSettings = z.infer<typeof adminSignupSettingsSchema>;

export const adminSetSignupModeRequestSchema = z
  .object({ mode: z.enum(SIGNUP_MODES), reason: adminReasonSchema })
  .strict();
export type AdminSetSignupModeRequest = z.infer<typeof adminSetSignupModeRequestSchema>;

export const INVITE_CODE_STATES = ['active', 'used_up', 'expired', 'revoked'] as const;
export type InviteCodeState = (typeof INVITE_CODE_STATES)[number];
export const INVITE_CODE_MAX_USES = 100;

export const adminInviteCodeSchema = z
  .object({
    id: z.uuid(),
    /** The last 4 characters; the full code is shown only once, when it is created. */
    hint: z.string(),
    label: z.string(),
    maxUses: z.number().int(),
    usedCount: z.number().int(),
    expiresAt: z.iso.datetime().nullable(),
    revokedAt: z.iso.datetime().nullable(),
    state: z.enum(INVITE_CODE_STATES),
    createdAt: z.iso.datetime(),
  })
  .openapi('AdminInviteCode');
export type AdminInviteCode = z.infer<typeof adminInviteCodeSchema>;

export const adminInviteCodeListQuerySchema = z.object({ cursor }).strict();
export const adminInviteCodeListSchema = z
  .object({ items: z.array(adminInviteCodeSchema), nextCursor: z.string().nullable() })
  .openapi('AdminInviteCodeList');
export type AdminInviteCodeList = z.infer<typeof adminInviteCodeListSchema>;

export const adminCreateInviteCodeRequestSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, { error: 'Say who the code is for.' })
      .max(120, { error: 'Keep the label under 120 characters.' }),
    maxUses: z
      .number({ error: 'Enter a whole number.' })
      .int({ error: 'Enter a whole number.' })
      .min(1, { error: 'Allow at least 1 use.' })
      .max(INVITE_CODE_MAX_USES, { error: `Allow at most ${INVITE_CODE_MAX_USES} uses.` }),
    expiresAt: z.iso.datetime().nullable().optional(),
    reason: adminReasonSchema,
  })
  .strict();
export type AdminCreateInviteCodeRequest = z.infer<typeof adminCreateInviteCodeRequestSchema>;

/** The only response that carries the plain code. */
export const adminCreatedInviteCodeSchema = z
  .object({ inviteCode: adminInviteCodeSchema, code: z.string() })
  .openapi('AdminCreatedInviteCode');
export type AdminCreatedInviteCode = z.infer<typeof adminCreatedInviteCodeSchema>;

export const adminRevokeInviteCodeRequestSchema = z.object({ reason: adminReasonSchema }).strict();
