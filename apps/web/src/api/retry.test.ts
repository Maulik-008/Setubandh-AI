import { describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { retryDelay, shouldRetry } from './retry';

const limited = (retryAfterSeconds?: number) =>
  new ApiError('RATE_LIMITED', 'Too many requests.', 429, { retryAfterSeconds });

describe('retrying failed reads', () => {
  it('waits out a rate limit for as long as the server says', () => {
    expect(shouldRetry(0, limited(13))).toBe(true);
    expect(retryDelay(0, limited(13))).toBe(13_000);
    expect(retryDelay(0, limited())).toBe(1_000);
  });

  it('gives up on a long rate limit, and after two retries', () => {
    expect(shouldRetry(0, limited(900))).toBe(false);
    expect(shouldRetry(2, limited(5))).toBe(false);
  });

  it('retries server and network errors with a growing delay, and no other client error', () => {
    expect(shouldRetry(1, new ApiError('INTERNAL', 'x', 500))).toBe(true);
    expect(shouldRetry(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldRetry(0, new ApiError('NOT_FOUND', 'x', 404))).toBe(false);
    expect([0, 1, 2].map((n) => retryDelay(n, new TypeError('x')))).toEqual([1000, 2000, 4000]);
  });
});
