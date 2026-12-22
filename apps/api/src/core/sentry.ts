import * as Sentry from '@sentry/node';
import { SENTRY_DATA_COLLECTION, scrubSentryBreadcrumb, scrubSentryEvent } from '@setubandh/shared';
import type { AppEnv } from './env';

/**
 * Error tracking (M1-34; requirements §14.6), on only when SENTRY_DSN is set. Call before Nest
 * starts. No tracing, and data collection off (SENTRY_DATA_COLLECTION); every event and breadcrumb goes through
 * the shared scrubber (rule 7), which drops bodies, cookies, query strings and auth headers.
 */
export function initSentry(
  env: Pick<AppEnv, 'SENTRY_DSN' | 'SENTRY_RELEASE' | 'NODE_ENV'>,
): boolean {
  if (!env.SENTRY_DSN) return false;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    ...(env.SENTRY_RELEASE ? { release: env.SENTRY_RELEASE } : {}),
    dataCollection: SENTRY_DATA_COLLECTION,
    initialScope: { tags: { app: 'api' } },
    beforeSend: (event, hint) => scrubSentryEvent(event, hint.originalException),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
  });
  return true;
}

/** Reports an unexpected (5xx) error; a no-op while Sentry is off. */
export function reportError(error: unknown, requestId: string): void {
  Sentry.captureException(error, { tags: { requestId } });
}

/** Sends what is queued before the process exits. */
export async function flushSentry(): Promise<void> {
  await Sentry.close(2_000);
}
