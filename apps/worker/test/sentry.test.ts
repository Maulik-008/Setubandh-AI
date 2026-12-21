import { UnrecoverableError, type Job } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { initSentry, isFinalFailure } from '../src/core/sentry';

const job = (attemptsMade: number, attempts?: number) =>
  ({ attemptsMade, opts: attempts === undefined ? {} : { attempts } }) as unknown as Job;

// M1-34: only a job that will not run again is reported; retried attempts are only counted.
describe('isFinalFailure', () => {
  it('is false while attempts remain', () => {
    expect(isFinalFailure(job(1, 3), new Error('timeout'))).toBe(false);
    expect(isFinalFailure(job(2, 3), new Error('timeout'))).toBe(false);
  });

  it('is true on the last attempt, or a single-attempt job', () => {
    expect(isFinalFailure(job(3, 3), new Error('timeout'))).toBe(true);
    expect(isFinalFailure(job(1), new Error('timeout'))).toBe(true);
  });

  it('is true for an UnrecoverableError whatever the attempts', () => {
    expect(isFinalFailure(job(1, 5), new UnrecoverableError('bad job'))).toBe(true);
  });
});

describe('initSentry', () => {
  it('stays off without a DSN', () => {
    expect(initSentry({ SENTRY_DSN: '', SENTRY_RELEASE: '', NODE_ENV: 'test' })).toBe(false);
  });
});
