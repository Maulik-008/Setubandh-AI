/** @setubandh/shared: Zod schemas, DTO types, enums, permission constants and error codes shared by API and UI. */
export const PACKAGE_NAME = '@setubandh/shared';
export { z } from './zod';
export {
  AppError,
  ERROR_CODES,
  errorResponseSchema,
  type ErrorCode,
  type ErrorResponse,
} from './errors';
export * from './enums';
export * from './auth';
export * from './permissions';
export * from './workspaces';
export * from './audit';
export * from './jobs';
export * from './files';
export * from './meta';
export * from './channels';
export * from './normalised';
export * from './messaging';
export * from './inbox';
export * from './realtime';
export * from './saved-replies';
export * from './window';
export * from './templates';
export { logSafeError, type LogSafeError } from './log-safe-error';
export * from './sentry-scrub';
export * from './contacts';
export * from './home';
export * from './notifications';
export * from './limits';
export * from './legal';
export * from './admin';
