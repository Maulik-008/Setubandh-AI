import * as Sentry from '@sentry/node';
import { SENTRY_DATA_COLLECTION, scrubSentryBreadcrumb, scrubSentryEvent } from '@setubandh/shared';
import type { Job } from 'bullmq';
import type { AppEnv } from './env';

/**
 * Error tracking for the worker (M1-34), on only when SENTRY_DSN is set. Same settings as the
 * API: no tracing, data collection off, the shared scrubber on every event.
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
    initialScope: { tags: { app: 'worker' } },
    beforeSend: (event, hint) => scrubSentryEvent(event, hint.originalException),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
  });
  return true;
}

/** True when BullMQ will not run the job again. */
export function isFinalFailure(job: Job, error: Error): boolean {
  return error.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);
}

/**
 * Reports a job that failed for the last time; tags carry the queue, job name and id, never its
 * data (job data can hold message text). A no-op while Sentry is off.
 */
export function reportJobFailure(queue: string, job: Job, error: Error): void {
  Sentry.captureException(error, {
    tags: { queue, job: job.name, jobId: job.id ?? 'unknown', attempts: String(job.attemptsMade) },
  });
}

export async function flushSentry(): Promise<void> {
  await Sentry.close(2_000);
}
