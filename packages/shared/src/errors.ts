import { z } from './zod';

/**
 * Every error code the API can return (requirements §12.1). Messages are plain language a user
 * can act on; endpoints may pass a more specific message. Add codes here, never inline.
 */
export const ERROR_CODES = {
  BAD_REQUEST: {
    status: 400,
    message: 'The request could not be read. Check its format and try again.',
  },
  UNAUTHENTICATED: { status: 401, message: 'Please sign in to continue.' },
  FORBIDDEN: { status: 403, message: 'You do not have permission to do this.' },
  NOT_FOUND: { status: 404, message: 'We could not find what you asked for.' },
  METHOD_NOT_ALLOWED: { status: 405, message: 'This action is not supported here.' },
  CONFLICT: { status: 409, message: 'This conflicts with a recent change. Refresh and try again.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'This is too large to upload.' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: 'This content type is not supported.' },
  VALIDATION_FAILED: { status: 422, message: 'Some fields need attention.' },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Wait a moment and try again.' },
  INVALID_CREDENTIALS: { status: 401, message: 'Email or password is incorrect.' },
  SESSION_REVOKED: { status: 401, message: 'Your session has ended. Please sign in again.' },
  TOKEN_INVALID: {
    status: 400,
    message: 'This link is invalid or has expired. Request a new one.',
  },
  EMAIL_NOT_VERIFIED: {
    status: 403,
    message: 'Verify your email address first. Check your inbox for the link.',
  },
  PASSWORD_REJECTED: { status: 422, message: 'Choose a different password.' },
  TOO_MANY_ATTEMPTS: { status: 429, message: 'Too many attempts. Wait 15 minutes and try again.' },
  WORKSPACE_REQUIRED: {
    status: 400,
    message: 'Choose a workspace first (X-Workspace-Id header missing or invalid).',
  },
  WORKSPACE_NOT_MEMBER: { status: 403, message: 'You are not a member of this workspace.' },
  WORKSPACE_LIMIT_REACHED: {
    status: 409,
    message: 'You already own the maximum number of workspaces (3).',
  },
  PLAN_LIMIT_REACHED: {
    status: 409,
    message:
      'Your plan does not allow more of these. Remove one first, or contact us to raise the limit.',
  },
  CHANNEL_CONNECT_FAILED: {
    status: 502,
    message: 'Meta could not finish connecting the channel. Nothing was saved; try again.',
  },
  ADMIN_LOGIN_FAILED: {
    status: 401,
    message: 'That email, password or code is not right.',
  },
  INVITE_CODE_REQUIRED: {
    status: 403,
    message:
      'Signup is by invitation during the private beta. Enter the invite code you were given.',
  },
  WORKSPACE_SUSPENDED: {
    status: 403,
    message: 'This workspace is suspended, so messages cannot be sent. Contact support.',
  },
  CHANNEL_DISCONNECTED: {
    status: 409,
    message: 'This channel is disconnected. Reconnect it in Settings › Channels, then send again.',
  },
  CONVERSATION_WINDOW_CLOSED: {
    status: 409,
    message: 'The 24-hour window is closed. Send an approved template to restart the chat.',
  },
  MEDIA_NOT_READY: {
    status: 409,
    message: 'This file is still being downloaded from the channel, or the download failed.',
  },
  INVITATION_INVALID: {
    status: 400,
    message: 'This invitation is invalid, used or expired. Ask for a new one.',
  },
  INTERNAL: { status: 500, message: 'Something went wrong on our side. Please try again.' },
  SERVICE_UNAVAILABLE: {
    status: 503,
    message: 'The service is temporarily unavailable. Please try again shortly.',
  },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Throw this for every expected failure; the API error filter turns it into the §12.1 shape. */
export class AppError extends Error {
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    readonly code: ErrorCode,
    options: { message?: string; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(options.message ?? ERROR_CODES[code].message, { cause: options.cause });
    this.name = 'AppError';
    this.status = ERROR_CODES[code].status;
    this.details = options.details;
  }
}

/** Response body for every error (requirements §12.1). */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().min(1),
  }),
});

export type ErrorResponse = z.infer<typeof errorResponseSchema>;
