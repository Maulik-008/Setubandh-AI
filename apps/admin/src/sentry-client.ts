import * as Sentry from '@sentry/react';
import { SENTRY_DATA_COLLECTION, scrubSentryBreadcrumb, scrubSentryEvent } from '@setubandh/shared';
import type { SentryPageConfig } from './sentry';

/** Loaded only when sentry.ts finds a DSN on the page. No tracing, replay or user data. */
export function init({ dsn, release }: SentryPageConfig): void {
  Sentry.init({
    dsn,
    ...(release ? { release } : {}),
    environment: 'production',
    dataCollection: SENTRY_DATA_COLLECTION,
    initialScope: { tags: { app: 'admin' } },
    beforeSend: (event, hint) => scrubSentryEvent(event, hint.originalException),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
  });
}
