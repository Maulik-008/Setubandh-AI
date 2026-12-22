/**
 * A loggable description of a thrown value that never carries query parameters or row values
 * (rule 7: no secrets, tokens or message bodies in logs).
 *
 * drizzle-orm puts every query parameter in a failed query's message, and Postgres puts row
 * values in `message` and `detail`. For those errors only the query text and the driver's
 * machine fields are kept. Other errors keep their message and stack.
 */
export interface LogSafeError {
  type: string;
  message?: string;
  stack?: string;
  query?: string;
  code?: string;
  table?: string;
  constraint?: string;
  routine?: string;
  cause?: LogSafeError;
}

const DRIVER_FIELDS = ['code', 'table', 'constraint', 'routine'] as const;

function isDatabaseError(error: Error): boolean {
  const code = (error as { code?: unknown }).code;
  // Postgres SQLSTATE codes are five characters, e.g. 23505.
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && 'routine' in error;
}

export function logSafeError(value: unknown, depth = 0): LogSafeError {
  if (!(value instanceof Error)) return { type: typeof value };
  const safe: LogSafeError = { type: value.name || value.constructor.name };
  const query = (value as { query?: unknown }).query;
  const hasParams = 'params' in value && typeof query === 'string';
  if (hasParams) {
    safe.query = query;
  } else if (isDatabaseError(value)) {
    for (const field of DRIVER_FIELDS) {
      const fieldValue = (value as unknown as Record<string, unknown>)[field];
      if (typeof fieldValue === 'string') safe[field] = fieldValue;
    }
  } else {
    safe.message = value.message;
    if (value.stack) safe.stack = value.stack;
  }
  if (value.cause !== undefined && depth < 3) safe.cause = logSafeError(value.cause, depth + 1);
  return safe;
}
