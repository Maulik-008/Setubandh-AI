import { ApiError } from './client';

const MAX_RETRIES = 2;
/** The per-user limit resets every minute (M1-33). A longer wait is better shown as an error. */
const MAX_WAIT_MS = 60_000;

/** How long a "too many requests" answer asks to wait; null for any other error. */
function rateLimitWait(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  const seconds = Number(error.details?.retryAfterSeconds);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000;
}

/**
 * Which failed reads are tried again. Client errors (4xx) will not fix themselves, except a rate
 * limit: it ends by itself, so the screen keeps loading instead of showing an error.
 */
export function shouldRetry(count: number, error: unknown): boolean {
  if (count >= MAX_RETRIES) return false;
  const wait = rateLimitWait(error);
  if (wait !== null) return wait <= MAX_WAIT_MS;
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500);
}

/** The time the server asked for, else 1 s, 2 s, … as TanStack Query does by default. */
export function retryDelay(count: number, error: unknown): number {
  return rateLimitWait(error) ?? Math.min(1000 * 2 ** count, 30_000);
}
