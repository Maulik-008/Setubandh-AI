import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, memberships, pushSubscriptions, sql, type Database } from '@setubandh/db';
import { vapidKeysUsable, type NotificationsPushJob } from '@setubandh/shared';
import { generateRequestDetails } from 'web-push';
import { DATABASE } from '../../core/database';
import { ENV, type AppEnv } from '../../core/env';

/** A push older than this is not worth showing; the push service drops it (RFC 8030 TTL). */
export const PUSH_TTL_SECONDS = 3600;
const SEND_TIMEOUT_MS = 10_000;

export interface PushOutcome {
  sent: number;
  /** Subscriptions the push service said are gone (404/410), deleted. */
  removed: number;
  failed: number;
}

/** A push service refused for a reason worth retrying (5xx, 429, network). */
export class PushRetryableError extends Error {
  constructor(readonly failed: number) {
    super(`${failed} push(es) failed and may succeed later`);
    this.name = 'PushRetryableError';
  }
}

/**
 * Sends one browser push to every device of one member (M1-29; FR-NOT-02). web-push builds the
 * request (VAPID and payload encryption); fetch sends it. Platform scope: a subscription belongs
 * to the person, read through their membership. Never logs endpoints, keys or the payload.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly vapid: { subject: string; publicKey: string; privateKey: string } | null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ENV) env: AppEnv,
  ) {
    this.vapid = vapidKeysUsable(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY)
      ? {
          subject: vapidSubject(env),
          publicKey: env.VAPID_PUBLIC_KEY,
          privateKey: env.VAPID_PRIVATE_KEY,
        }
      : null;
  }

  get enabled(): boolean {
    return this.vapid !== null;
  }

  async send(job: NotificationsPushJob): Promise<PushOutcome> {
    const outcome: PushOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.vapid) return outcome;
    const subscriptions = await this.db.platform
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .innerJoin(memberships, eq(memberships.userId, pushSubscriptions.userId))
      .where(
        sql`${memberships.id} = ${job.membershipId} AND ${memberships.tenantId} = ${job.tenantId} AND ${memberships.status} = 'active'`,
      );

    const body = JSON.stringify(job.payload);
    for (const s of subscriptions) {
      const request = generateRequestDetails(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        body,
        {
          vapidDetails: this.vapid,
          TTL: PUSH_TTL_SECONDS,
          // A newer push for the same conversation replaces this one at the push service.
          topic: topicFor(job.payload.tag),
          urgency: job.notificationType === 'new_conversation' ? 'normal' : 'high',
          contentEncoding: 'aes128gcm',
        },
      );
      let status: number;
      try {
        const res = await fetch(request.endpoint, {
          method: 'POST',
          // fetch sets Content-Length itself.
          headers: Object.fromEntries(
            Object.entries(request.headers)
              .filter(([k]) => k.toLowerCase() !== 'content-length')
              .map(([k, v]) => [k, String(v)]),
          ),
          body: request.body ? new Uint8Array(request.body) : null,
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        status = res.status;
        await res.body?.cancel();
      } catch {
        status = 0;
      }
      if (status >= 200 && status < 300) {
        outcome.sent += 1;
        await this.db.platform
          .update(pushSubscriptions)
          .set({ lastUsedAt: sql`now()`, failureCount: 0 })
          .where(eq(pushSubscriptions.id, s.id));
      } else if (status === 404 || status === 410) {
        outcome.removed += 1;
        await this.db.platform.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      } else {
        outcome.failed += 1;
        await this.db.platform
          .update(pushSubscriptions)
          .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
          .where(eq(pushSubscriptions.id, s.id));
        this.logger.warn(
          { tenantId: job.tenantId, membershipId: job.membershipId, status },
          'Browser push refused',
        );
      }
    }
    this.logger.log(
      {
        tenantId: job.tenantId,
        membershipId: job.membershipId,
        type: job.notificationType,
        ...outcome,
      },
      'Browser push sent',
    );
    // Retried by BullMQ. Devices that already got it see the same tag replaced, not a second one.
    if (outcome.failed > 0) throw new PushRetryableError(outcome.failed);
    return outcome;
  }
}

/**
 * Who push services contact about this sender (RFC 8292 `sub`): the app's https URL, or, where the
 * app runs on plain http (local, sandbox), the sender address of our email.
 */
function vapidSubject(env: AppEnv): string {
  if (env.APP_URL.startsWith('https://')) return env.APP_URL;
  const address = /<([^>]+)>/.exec(env.SMTP_FROM)?.[1] ?? env.SMTP_FROM;
  return `mailto:${address.trim()}`;
}

/** RFC 8030 Topic: at most 32 base64url characters. */
function topicFor(tag: string): string {
  return tag.replace(/[^A-Za-z0-9_-]/g, '').slice(-32);
}
