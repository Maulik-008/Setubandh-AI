import { describe, expect, it } from 'vitest';
import { logSafeError } from '../src/index';

/** Shaped like drizzle-orm 0.45's DrizzleQueryError: the message carries every query parameter. */
class FakeDrizzleQueryError extends Error {
  constructor(
    readonly query: string,
    readonly params: unknown[],
    override readonly cause?: unknown,
  ) {
    super(`Failed query: ${query}\nparams: ${params.join(',')}`);
    this.name = 'DrizzleQueryError';
  }
}

/** Shaped like a node-postgres DatabaseError. */
function pgError(): Error {
  return Object.assign(
    new Error('invalid input syntax for type uuid: "hello from +919999999999"'),
    {
      name: 'error',
      code: '22P02',
      detail: 'Key (phone)=(+919999999999) already exists.',
      table: 'webhook_events',
      constraint: 'webhook_events_pkey',
      routine: 'string_to_uuid',
    },
  );
}

describe('logSafeError (rule 7: no secrets or message bodies in logs)', () => {
  it('drops the parameters and message of a failed database query', () => {
    const secret = '{"text":{"body":"my card number is 4111"}}';
    const error = new FakeDrizzleQueryError(
      'insert into "webhook_events" values ($1, $2)',
      ['id-1', secret],
      pgError(),
    );
    const safe = logSafeError(error);
    const text = JSON.stringify(safe);
    expect(text).not.toContain('4111');
    expect(text).not.toContain('+919999999999');
    expect(safe).toMatchObject({
      type: 'DrizzleQueryError',
      query: 'insert into "webhook_events" values ($1, $2)',
      cause: { code: '22P02', table: 'webhook_events', constraint: 'webhook_events_pkey' },
    });
  });

  it('keeps the message and stack of ordinary errors', () => {
    const safe = logSafeError(new TypeError('x is not a function'));
    expect(safe).toMatchObject({ type: 'TypeError', message: 'x is not a function' });
    expect(safe.stack).toContain('TypeError');
  });

  it('keeps only the safe fields of a database driver error', () => {
    const safe = logSafeError(pgError());
    expect(JSON.stringify(safe)).not.toContain('+919999999999');
    expect(safe).toMatchObject({ code: '22P02', routine: 'string_to_uuid' });
  });

  it('describes non-errors without their content', () => {
    expect(logSafeError('secret body')).toEqual({ type: 'string' });
    expect(logSafeError(undefined)).toEqual({ type: 'undefined' });
  });
});
