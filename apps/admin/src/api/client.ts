import { errorResponseSchema, type AdminSessionResponse } from '@setubandh/shared';

/**
 * The one way the admin app talks to the API (M1-30), like the tenant app's client:
 * - the admin access token lives in memory only;
 * - a 401 triggers one silent refresh through the `sb_admin_refresh` cookie, shared by every
 *   caller that hit it at the same time, then the request is retried once;
 * - errors become `ApiError` with the API's code and plain-language message.
 */

export const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get fields(): Record<string, string> {
    const fields = this.details?.fields;
    return fields && typeof fields === 'object' ? (fields as Record<string, string>) : {};
  }
}

let accessToken: string | null = null;
let refreshing: Promise<AdminSessionResponse | null> | null = null;
const signedOutListeners = new Set<() => void>();

export const session = {
  setAccessToken: (token: string | null) => {
    accessToken = token;
  },
  onSignedOut: (listener: () => void) => {
    signedOutListeners.add(listener);
    return () => signedOutListeners.delete(listener);
  },
};

async function toError(response: Response): Promise<ApiError> {
  const parsed = errorResponseSchema.safeParse(await response.json().catch(() => null));
  if (parsed.success) {
    const { code, message, details } = parsed.data.error;
    return new ApiError(code, message, response.status, details);
  }
  return new ApiError(
    'INTERNAL',
    'Something went wrong on our side. Please try again.',
    response.status,
  );
}

const networkError = () =>
  new ApiError('NETWORK', 'We could not reach the API. Check your connection and try again.', 0);

/** Two tabs refreshed at the same moment: the other one won, so ask again with its cookie. */
const REFRESH_CONFLICT_TRIES = 3;
const REFRESH_CONFLICT_WAIT_MS = 300;

async function requestRefresh(
  tries = REFRESH_CONFLICT_TRIES,
): Promise<AdminSessionResponse | null> {
  const response = await fetch(`${API_BASE}/admin/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
  }).catch(() => {
    throw networkError();
  });
  if (response.ok) {
    const body = (await response.json()) as AdminSessionResponse;
    accessToken = body.accessToken;
    return body;
  }
  if (response.status === 401 || response.status === 403) return null;
  if (response.status === 409 && tries > 0) {
    await new Promise((resolve) => setTimeout(resolve, REFRESH_CONFLICT_WAIT_MS));
    return requestRefresh(tries - 1);
  }
  throw await toError(response);
}

/**
 * Exchange the refresh cookie for a new access token. Concurrent callers share one request.
 * Null means the server ended the session. Anything else that goes wrong (no connection, the API
 * restarting, a rate limit) throws: the session is still good, so nobody is signed out for it.
 */
export function refreshSession(): Promise<AdminSessionResponse | null> {
  refreshing ??= requestRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Waits between tries to restore the session while the API cannot be reached. */
export const restoreWaitMs = (attempt: number) => Math.min(1000 * 2 ** attempt, 15_000);

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT';
  body?: unknown;
}

export async function api<T>(
  path: string,
  options: RequestOptions = {},
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'include',
    });
  } catch {
    throw networkError();
  }

  if (
    response.status === 401 &&
    accessToken !== null &&
    !retried &&
    !path.startsWith('/admin/auth/')
  ) {
    if (await refreshSession()) return api<T>(path, options, true);
    accessToken = null;
    signedOutListeners.forEach((listener) => listener());
  }
  if (!response.ok) throw await toError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** A query string from the set values only. */
export function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const errorMessage = (e: unknown) =>
  e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
