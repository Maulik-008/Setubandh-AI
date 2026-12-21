import { logSafeError } from './log-safe-error';

/**
 * Scrubbing for Sentry events (M1-34; rule 7: no secrets, tokens or message bodies leave the
 * server). Used as `beforeSend` / `beforeBreadcrumb` by the API, the worker and both browser apps.
 * The types are the parts of Sentry's event this touches, so this package needs no Sentry import.
 */
export interface ScrubbableBreadcrumb {
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface ScrubbableEvent {
  request?: {
    url?: string;
    method?: string;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
    headers?: Record<string, string>;
    env?: unknown;
  };
  user?: { id?: string | number } & Record<string, unknown>;
  exception?: { values?: Array<{ type?: string; value?: string }> };
  breadcrumbs?: ScrubbableBreadcrumb[];
}

/** Request headers worth keeping; everything else (authorization, cookies, workspace id) goes. */
const KEPT_HEADER_NAMES = ['user-agent', 'content-type', 'x-request-id'];
const KEPT_HEADERS = new Set(KEPT_HEADER_NAMES);

/**
 * Sentry's `dataCollection` option for every app: collect nothing about users, cookies, bodies,
 * query strings, queries, queue payloads or stack-frame variables, and only harmless request
 * headers. The scrubber below runs on top, in case an integration still adds something.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: KEPT_HEADER_NAMES }, response: false },
  httpBodies: [] as never[],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};
/** Breadcrumb fields that can hold a URL. */
const URL_FIELDS = ['url', 'from', 'to'] as const;
/** Breadcrumb fields that can hold a body. */
const BODY_FIELDS = ['body', 'request_body', 'response_body', 'requestBody', 'responseBody'];

/** A URL without its query string or fragment: filters, search text and tokens live there. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** drizzle-orm appends every parameter to a failed query's message after `params:`. */
function withoutParams(value: string): string {
  const cut = value.indexOf('\nparams:');
  return cut === -1 ? value : value.slice(0, cut);
}

/** Returns the breadcrumb without bodies or query strings, or null to drop it (console output). */
export function scrubSentryBreadcrumb<B extends ScrubbableBreadcrumb>(breadcrumb: B): B | null {
  if (breadcrumb.category === 'console') return null;
  if (breadcrumb.data) {
    const data = { ...breadcrumb.data };
    for (const field of URL_FIELDS) {
      if (typeof data[field] === 'string') data[field] = stripQuery(data[field]);
    }
    for (const field of BODY_FIELDS) delete data[field];
    breadcrumb.data = data;
  }
  if (breadcrumb.category === 'navigation' && typeof breadcrumb.message === 'string') {
    breadcrumb.message = stripQuery(breadcrumb.message);
  }
  return breadcrumb;
}

/**
 * Removes request bodies, cookies, query strings and every header but a few harmless ones; keeps
 * only the user's id; cuts query parameters out of failed-query messages; and replaces the
 * message of a database error (Postgres puts row values in it) with its type and SQLSTATE code.
 * `original` is the thrown value (Sentry's `hint.originalException`).
 */
export function scrubSentryEvent<E extends ScrubbableEvent>(event: E, original?: unknown): E {
  const request = event.request;
  if (request) {
    delete request.data;
    delete request.cookies;
    delete request.query_string;
    delete request.env;
    if (request.url) request.url = stripQuery(request.url);
    if (request.headers) {
      request.headers = Object.fromEntries(
        Object.entries(request.headers).filter(([name]) => KEPT_HEADERS.has(name.toLowerCase())),
      );
    }
  }
  if (event.user) {
    const id = event.user.id;
    event.user = id === undefined ? {} : { id };
  }
  const values = event.exception?.values;
  if (values?.length) {
    for (const entry of values) {
      if (entry.value) entry.value = withoutParams(entry.value);
    }
    // Sentry lists the main exception last and its causes before it, deepest first: walk the
    // thrown value's cause chain from the end so each entry meets the error it came from.
    let error: unknown = original;
    for (let i = values.length - 1; i >= 0 && error instanceof Error; i--) {
      const safe = logSafeError(error);
      if (safe.message === undefined) {
        values[i]!.value = [safe.type, safe.code, safe.query].filter(Boolean).join(' ');
      }
      error = error.cause;
    }
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs
      .map((breadcrumb) => scrubSentryBreadcrumb(breadcrumb))
      .filter((breadcrumb): breadcrumb is ScrubbableBreadcrumb => breadcrumb !== null);
  }
  return event;
}
