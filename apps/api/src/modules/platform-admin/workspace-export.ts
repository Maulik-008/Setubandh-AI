import {
  attachments,
  contactIdentities,
  contacts,
  conversations,
  eq,
  getTableColumns,
  messages,
  notes,
  platformAdmins,
  tenants,
  type Database,
} from '@setubandh/db';
import { LEGAL_VERSION } from '@setubandh/shared';
import { strToU8, zipSync } from 'fflate';
import { PlatformAuditService } from '../audit';

// Workspace export (M1-32; plan P10-01, requirements FR-ADM-09). Run by `pnpm
// admin:export-workspace`: every row is read inside withTenant (app role, RLS on).

const TABLES = {
  contacts,
  contact_identities: contactIdentities,
  conversations,
  messages,
  notes,
  // Media is not included: the list names each file, its kind and its message.
  attachments,
} as const;
type TableName = keyof typeof TABLES;

/** Columns left out of the export: storage internals and the channel's own media handles. */
const OMIT: Partial<Record<TableName, string[]>> = {
  attachments: ['storageKey', 'externalMediaId'],
};

export interface ExportInput {
  tenantId: string;
  adminEmail: string;
  reason: string;
}

export interface WorkspaceExport {
  filename: string;
  zip: Uint8Array;
  counts: Record<TableName, number>;
}

/** One CSV cell (RFC 4180): objects as JSON, dates as ISO 8601, quoted when needed. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (value instanceof Date) text = value.toISOString();
  else if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    text = value.toString();
  else text = JSON.stringify(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(cell).join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell(row[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Thrown for a mistake the operator can fix; the script prints it and exits 1. */
export class ScriptInputError extends Error {}

export async function findAdmin(db: Database, email: string): Promise<{ id: string }> {
  const [admin] = await db.platform
    .select({ id: platformAdmins.id, status: platformAdmins.status })
    .from(platformAdmins)
    .where(eq(platformAdmins.email, email.trim()));
  if (!admin || admin.status !== 'active') {
    throw new ScriptInputError(`No active platform admin has the email ${email}.`);
  }
  return admin;
}

export async function findWorkspace(
  db: Database,
  tenantId: string,
): Promise<{ id: string; name: string; slug: string }> {
  const valid = /^[0-9a-f-]{36}$/i.test(tenantId);
  const [tenant] = valid
    ? await db.platform
        .select({ id: tenants.id, name: tenants.name, slug: tenants.slug })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
    : [];
  if (!tenant) throw new ScriptInputError(`No workspace has the id ${tenantId}.`);
  return tenant;
}

export function requireReason(reason: string | undefined): string {
  if (!reason?.trim()) throw new ScriptInputError('Give a reason with --reason "<text>".');
  return reason.trim();
}

export async function exportWorkspace(
  db: Database,
  input: ExportInput,
  now = new Date(),
): Promise<WorkspaceExport> {
  const reason = requireReason(input.reason);
  const admin = await findAdmin(db, input.adminEmail);
  const tenant = await findWorkspace(db, input.tenantId);

  const files: Record<string, Uint8Array> = {};
  const counts = {} as Record<TableName, number>;
  for (const [name, table] of Object.entries(TABLES) as [TableName, (typeof TABLES)[TableName]][]) {
    const columns = Object.keys(getTableColumns(table)).filter(
      (c) => !(OMIT[name] ?? []).includes(c),
    );
    const rows = (await db.withTenant(tenant.id, null, (tx) => tx.select().from(table))) as Record<
      string,
      unknown
    >[];
    const kept = rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c]])));
    counts[name] = kept.length;
    files[`${name}.csv`] = strToU8(toCsv(columns, kept));
    files[`${name}.json`] = strToU8(JSON.stringify(kept, null, 2));
  }
  files['manifest.json'] = strToU8(
    JSON.stringify(
      {
        workspaceId: tenant.id,
        workspaceName: tenant.name,
        legalVersion: LEGAL_VERSION,
        exportedAt: now.toISOString(),
        counts,
        note: 'Media files are not included; attachments lists each file.',
      },
      null,
      2,
    ),
  );
  const zip = zipSync(files, { level: 6, mtime: now });

  await new PlatformAuditService(db).record({
    adminId: admin.id,
    tenantId: tenant.id,
    action: 'tenant.export',
    target: { type: 'tenant', id: tenant.id },
    after: { counts },
    reason,
  });
  return {
    filename: `export-${tenant.slug}-${now.toISOString().slice(0, 10)}.zip`,
    zip,
    counts,
  };
}
