import { platformAdmins, eq, type Database } from '@setubandh/db';
import { passwordSchema, type AdminRole } from '@setubandh/shared';
import { createSecretBox } from '../../core/crypto';
import { hashPassword, type BreachedPasswordChecker } from '../auth';
import { adminTotp, newAdminTotpSecret } from './admin-totp';

export interface CreatedAdmin {
  id: string;
  /** Shown once to the person creating the admin; stored only sealed. */
  totpSecret: string;
  otpauthUrl: string;
}

/**
 * Create a platform admin with TOTP from the start (M1-30, FR-ADM-17). Used by
 * `pnpm admin:create` and by tests; there is no HTTP route that creates admins in MVP 1.
 */
export async function createPlatformAdmin(
  db: Database,
  deps: { encryptionKey: string; breached: BreachedPasswordChecker },
  input: { email: string; name: string; password: string; role?: AdminRole; totpSecret?: string },
): Promise<CreatedAdmin> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!email.includes('@') || !name) throw new Error('An email and a name are needed.');
  const password = passwordSchema.safeParse(input.password);
  if (!password.success) throw new Error(password.error.issues[0]!.message);
  if (await deps.breached.isBreached(input.password)) {
    throw new Error('This password appears in known data breaches. Choose another one.');
  }
  const existing = await db.platform.query.platformAdmins.findFirst({
    where: eq(platformAdmins.email, email),
  });
  if (existing) throw new Error(`An admin with the email ${email} already exists.`);
  const totpSecret = input.totpSecret ?? newAdminTotpSecret();
  const [row] = await db.platform
    .insert(platformAdmins)
    .values({
      email,
      name,
      passwordHash: await hashPassword(input.password),
      role: input.role ?? 'super_admin',
      totpSecretEnc: createSecretBox(deps.encryptionKey).seal(totpSecret),
    })
    .returning({ id: platformAdmins.id });
  return { id: row!.id, totpSecret, otpauthUrl: adminTotp(totpSecret, email).toString() };
}
