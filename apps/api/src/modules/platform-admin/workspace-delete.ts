import { eq, platformAuditLogs, tenants, webhookEvents, type Database } from '@setubandh/db';
import { findAdmin, findWorkspace, requireReason, ScriptInputError } from './workspace-export';

// Workspace deletion (M1-32; plan P10-01). Run by `pnpm admin:delete-workspace` with the admin
// database role: tenant audit logs are append-only for the app role, and deleting the tenants row
// removes every row that references it (all tenant tables cascade). The platform audit log has no
// foreign key, so its history and the new `tenant.delete` entry stay.

export interface DeleteInput {
  tenantId: string;
  /** Must equal the workspace's slug: a typed confirmation, not a flag that can be reused. */
  confirm: string;
  adminEmail: string;
  reason: string;
}

/** What the deletion needs from object storage. */
export interface WorkspaceObjects {
  deletePrefix(tenantId: string): Promise<number>;
}

export async function deleteWorkspace(
  adminDb: Database,
  storage: WorkspaceObjects,
  input: DeleteInput,
): Promise<{ name: string; objectsDeleted: number }> {
  const reason = requireReason(input.reason);
  const admin = await findAdmin(adminDb, input.adminEmail);
  const tenant = await findWorkspace(adminDb, input.tenantId);
  if (input.confirm !== tenant.slug) {
    throw new ScriptInputError(
      `The confirmation does not match. Pass --confirm ${tenant.slug} to delete "${tenant.name}".`,
    );
  }
  // Objects first: a failure here leaves the workspace in place to try again.
  const objectsDeleted = await storage.deletePrefix(tenant.id);
  await adminDb.platform.transaction(async (tx) => {
    await tx.insert(platformAuditLogs).values({
      adminId: admin.id,
      tenantId: tenant.id,
      action: 'tenant.delete',
      targetType: 'tenant',
      targetId: tenant.id,
      before: { name: tenant.name, slug: tenant.slug },
      after: { objectsDeleted },
      reason,
    });
    // Stored deliveries name the workspace without a foreign key (they can arrive unrouted).
    await tx.delete(webhookEvents).where(eq(webhookEvents.tenantId, tenant.id));
    await tx.delete(tenants).where(eq(tenants.id, tenant.id));
  });
  return { name: tenant.name, objectsDeleted };
}
