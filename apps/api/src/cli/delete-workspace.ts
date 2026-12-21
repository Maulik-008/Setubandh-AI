// `pnpm admin:delete-workspace --tenant <id> --confirm <slug> --admin <email> --reason "<text>"`
// (M1-32; plan P10-01): deletes the workspace's stored files and every row that belongs to it,
// and records `tenant.delete` in the platform audit log. Cannot be undone.
import { stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { createDatabase } from '@setubandh/db';
import { loadEnvOrExit } from '@setubandh/env';
import { StorageService } from '../modules/files';
import { deleteWorkspace, ScriptInputError } from '../modules/platform-admin';

const { values } = parseArgs({
  options: {
    tenant: { type: 'string' },
    confirm: { type: 'string' },
    admin: { type: 'string' },
    reason: { type: 'string' },
  },
});

async function main(): Promise<void> {
  if (!values.tenant || !values.admin || !values.confirm) {
    throw new ScriptInputError(
      'Usage: pnpm admin:delete-workspace --tenant <id> --confirm <slug> --admin <email> --reason "<text>"',
    );
  }
  const env = loadEnvOrExit();
  const db = createDatabase(env.DATABASE_ADMIN_URL, { max: 1 });
  const storage = new StorageService(env);
  try {
    const result = await deleteWorkspace(db, storage, {
      tenantId: values.tenant,
      confirm: values.confirm,
      adminEmail: values.admin,
      reason: values.reason ?? '',
    });
    stdout.write(
      `Deleted "${result.name}" and ${result.objectsDeleted} stored files. The platform audit log keeps the record.\n`,
    );
  } finally {
    storage.onApplicationShutdown();
    await db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
