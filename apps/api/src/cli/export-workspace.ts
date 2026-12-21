// `pnpm admin:export-workspace --tenant <id> --admin <email> --reason "<text>" [--out <file>]`
// (M1-32; plan P10-01): writes a ZIP of the workspace's contacts, conversations, messages and
// notes as CSV and JSON, and records `tenant.export` in the platform audit log.
import { writeFile } from 'node:fs/promises';
import { stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { createDatabase } from '@setubandh/db';
import { loadEnvOrExit } from '@setubandh/env';
import { exportWorkspace, ScriptInputError } from '../modules/platform-admin';

const { values } = parseArgs({
  options: {
    tenant: { type: 'string' },
    admin: { type: 'string' },
    reason: { type: 'string' },
    out: { type: 'string' },
  },
});

async function main(): Promise<void> {
  if (!values.tenant || !values.admin) {
    throw new ScriptInputError(
      'Usage: pnpm admin:export-workspace --tenant <id> --admin <email> --reason "<text>" [--out <file>]',
    );
  }
  const env = loadEnvOrExit();
  const db = createDatabase(env.DATABASE_URL, { max: 1 });
  try {
    const result = await exportWorkspace(db, {
      tenantId: values.tenant,
      adminEmail: values.admin,
      reason: values.reason ?? '',
    });
    const out = values.out ?? result.filename;
    await writeFile(out, result.zip, { flag: 'wx' });
    const counts = Object.entries(result.counts)
      .map(([name, n]) => `${name} ${n}`)
      .join(', ');
    stdout.write(`Exported to ${out} (${counts}).\n`);
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
