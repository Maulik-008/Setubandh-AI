// Audit actions (FR-AUD-01, M1-12). Named `area.verb`; add new actions here, never inline.
// Tenant audit log: what happened inside a workspace. Platform audit log: platform admin actions.

export const AUDIT_ACTIONS = [
  'member.invited',
  'member.role_changed',
  'member.removed',
  'invitation.accepted',
  'invitation.revoked',
  'workspace.settings_changed',
  'workspace.ownership_transferred',
  'channel.connected',
  // M1-26: channel health.
  'channel.needs_attention',
  'channel.disconnected',
  'channel.reconnected',
  // M1-32: a person asked Meta to delete their data; the ID is never stored here.
  'contact.deleted_by_request',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Platform admin actions (Admin lite, M1-30; later the full Super Admin). */
export const PLATFORM_AUDIT_ACTIONS = [
  'admin.login',
  'tenant.suspend',
  'tenant.unsuspend',
  'tenant.note',
  'tenant.change_limits',
  'webhook.replay',
  'tenant.impersonate',
  'settings.change',
  // M1-31
  'invite_code.create',
  'invite_code.revoke',
  // M1-32: the export and deletion scripts.
  'tenant.export',
  'tenant.delete',
] as const;
export type PlatformAuditAction = (typeof PLATFORM_AUDIT_ACTIONS)[number];
