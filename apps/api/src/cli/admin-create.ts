// `pnpm admin:create` (M1-30): create a platform admin with TOTP. Interactive by default; flags
// --email, --name and --role skip the questions. The password is always typed, never a flag, so it
// stays out of shell history. Prints the TOTP secret once.
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { createDatabase } from '@setubandh/db';
import { loadEnvOrExit } from '@setubandh/env';
import { ADMIN_ROLES, type AdminRole } from '@setubandh/shared';
import { HibpBreachedPasswords } from '../modules/auth';
import { createPlatformAdmin } from '../modules/platform-admin';

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } },
});

async function hiddenAnswer(question: string): Promise<string> {
  if (!stdin.isTTY) {
    // Piped input (scripts, CI): read one line.
    const rl = createInterface({ input: stdin });
    for await (const line of rl) return line;
    return '';
  }
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  let answer = '';
  for await (const chunk of stdin) {
    for (const char of String(chunk)) {
      if (char === '\r' || char === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdout.write('\n');
        return answer;
      }
      if (char === '\u0003') process.exit(130);
      answer = char === '\u007f' ? answer.slice(0, -1) : answer + char;
    }
  }
  return answer;
}

async function main(): Promise<void> {
  const env = loadEnvOrExit();
  const role = (values.role ?? 'super_admin') as AdminRole;
  if (!ADMIN_ROLES.includes(role))
    throw new Error(`The role must be one of ${ADMIN_ROLES.join(', ')}.`);
  let { email, name } = values;
  if (!email || !name) {
    const rl = createInterface({ input: stdin, output: stdout });
    email ??= await rl.question('Email: ');
    name ??= await rl.question('Name: ');
    rl.close();
  }
  const password = await hiddenAnswer('Password (at least 10 characters): ');
  const db = createDatabase(env.DATABASE_URL, { max: 1 });
  try {
    const created = await createPlatformAdmin(
      db,
      { encryptionKey: env.ENCRYPTION_KEY, breached: new HibpBreachedPasswords() },
      { email, name, password, role },
    );
    stdout.write(
      [
        '',
        `Admin created (${role}). Add this to an authenticator app now; it is not shown again.`,
        `  Secret: ${created.totpSecret}`,
        `  URL:    ${created.otpauthUrl}`,
        '',
      ].join('\n'),
    );
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
