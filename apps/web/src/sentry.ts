/**
 * Error tracking in the browser (M1-34), on only when the page carries a DSN. The app's Caddy
 * fills the two <meta> tags in index.html from SENTRY_DSN and SENTRY_RELEASE when the container
 * starts; in dev, tests and the e2e preview they hold the unfilled template text, so it stays off.
 * The SDK is a separate chunk, loaded only when it is on.
 */
export interface SentryPageConfig {
  dsn: string;
  release?: string;
}

const meta = (doc: Document, name: string) =>
  doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content.trim() ?? '';

export function sentryConfigFromPage(doc: Document = document): SentryPageConfig | null {
  const dsn = meta(doc, 'sentry-dsn');
  if (!/^https:\/\/[^\s{}]+$/.test(dsn)) return null;
  const release = meta(doc, 'sentry-release');
  return /^[\w.\-+]+$/.test(release) ? { dsn, release } : { dsn };
}

export function startSentry(doc: Document = document): void {
  const config = sentryConfigFromPage(doc);
  if (!config) return;
  // Losing error reports must never break the app.
  void import('./sentry-client').then((client) => client.init(config)).catch(() => undefined);
}
