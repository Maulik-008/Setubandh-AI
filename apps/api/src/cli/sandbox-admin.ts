// Sandbox only (M1-30): seed the demo platform admin with a fixed TOTP secret, or print its
// current code (--code). It also opens signup until an admin picks a mode (M1-31). Run by
// `pnpm sandbox` before the demo owner signs up; refuses outside a local sandbox.
import { stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { createDatabase } from '@setubandh/db';
import { loadEnvOrExit } from '@setubandh/env';
import { adminTotp, createPlatformAdmin, openSandboxSignup } from '../modules/platform-admin';

/** Not secrets: these only ever unlock the local sandbox, whose Meta and keys are fake. */
export const SANDBOX_ADMIN = {
  email: 'admin@sandbox.test',
  name: 'Sandbox Admin',
  password: 'Sandbox-Admin-2026!',
  totpSecret: 'KRSXG5CTMVRXEZLUKNSXG5CTMVRXEZLU',
} as const;

const { values } = parseArgs({ options: { code: { type: 'boolean' } } });

function isLoopback(url: string): boolean {
  const host = new URL(url).hostname;
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

async function main(): Promise<void> {
  const env = loadEnvOrExit();
  // The sandbox points Meta at a local fake; a real deployment never does (packages/env).
  if (env.NODE_ENV === 'production' || !isLoopback(env.META_GRAPH_BASE_URL)) {
    throw new Error('The sandbox admin is only for a local sandbox. Use pnpm admin:create.');
  }
  const totp = adminTotp(SANDBOX_ADMIN.totpSecret, SANDBOX_ADMIN.email);
  if (values.code) {
    stdout.write(`${totp.generate()}\n`);
    return;
  }
  const db = createDatabase(env.DATABASE_URL, { max: 1 });
  try {
    const signup = await openSandboxSignup(db);
    stdout.write(`signup ${signup}\n`);
    await createPlatformAdmin(
      db,
      // The sandbox has no network to the breach list; its password is fixed and local.
      { encryptionKey: env.ENCRYPTION_KEY, breached: { isBreached: () => Promise.resolve(false) } },
      { ...SANDBOX_ADMIN, role: 'super_admin' },
    );
    stdout.write('created\n');
  } catch (error) {
    if (error instanceof Error && error.message.includes('already exists')) {
      stdout.write('existing\n');
      return;
    }
    throw error;
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
