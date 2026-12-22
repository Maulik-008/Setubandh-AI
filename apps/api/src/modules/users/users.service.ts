import { Inject, Injectable } from '@nestjs/common';
import { and, eq, pushSubscriptions, sql, users, type Database } from '@setubandh/db';
import {
  AppError,
  type MeResponse,
  type PushSubscriptionInput,
  type UpdateMeRequest,
} from '@setubandh/shared';
import { uuidv7 } from 'uuidv7';
import { DATABASE } from '../../core/database';

type UserRow = typeof users.$inferSelect;

const toMe = (u: UserRow): MeResponse => ({
  id: u.id,
  email: u.email,
  name: u.name,
  emailVerified: u.emailVerifiedAt !== null,
  locale: u.locale,
  avatarUrl: u.avatarUrl,
  twoFactorEnabled: u.totpEnabled,
});

@Injectable()
export class UsersService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getMe(userId: string): Promise<MeResponse> {
    const user = await this.db.platform.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new AppError('UNAUTHENTICATED');
    return toMe(user);
  }

  async updateMe(userId: string, changes: UpdateMeRequest): Promise<MeResponse> {
    const [user] = await this.db.platform
      .update(users)
      .set(changes)
      .where(eq(users.id, userId))
      .returning();
    if (!user) throw new AppError('UNAUTHENTICATED');
    return toMe(user);
  }

  /**
   * Saves this browser's push subscription (M1-29). An endpoint seen before moves to this user:
   * the browser is now signed in as them. Never logged: the endpoint and keys are the device's.
   */
  async savePushSubscription(
    userId: string,
    subscription: PushSubscriptionInput,
    userAgent: string | undefined,
  ): Promise<void> {
    const values = {
      userId,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      userAgent: userAgent?.slice(0, 300) ?? null,
      failureCount: 0,
    };
    await this.db.platform
      .insert(pushSubscriptions)
      .values({ id: uuidv7(), endpoint: subscription.endpoint, ...values })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { ...values, updatedAt: sql`now()` },
      });
  }

  /** Removes this user's subscription for one endpoint; someone else's is left alone. */
  async deletePushSubscription(userId: string, endpoint: string): Promise<void> {
    await this.db.platform
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
  }
}
