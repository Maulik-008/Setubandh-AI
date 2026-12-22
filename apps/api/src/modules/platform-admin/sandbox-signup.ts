import { and, eq, isNull, systemSettings, type Database } from '@setubandh/db';

/**
 * Sandbox only (M1-31): open signup so developers can sign up, but only while no admin has ever
 * chosen a mode. Once an admin switches it in Admin lite, their choice is kept.
 */
export async function openSandboxSignup(db: Database): Promise<'opened' | 'kept'> {
  const changed = await db.platform
    .update(systemSettings)
    .set({ value: 'open', updatedAt: new Date() })
    .where(and(eq(systemSettings.key, 'signup_mode'), isNull(systemSettings.updatedBy)))
    .returning({ key: systemSettings.key });
  return changed.length > 0 ? 'opened' : 'kept';
}
