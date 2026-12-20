import type { MappedChannelError } from '@setubandh/shared';
import { GraphNetworkError, GraphTimeoutError, MetaApiError } from '../meta/graph';

// WhatsApp send errors in plain words (M1-17; requirements §10.5). One typed table, a test per
// row. The worker acts on `channelState` and `retry` (M1-18, M1-26). Messages are drafts for the
// owner's review (M1-17 spec).

type Row = Omit<MappedChannelError, 'code'>;

const RATE_LIMITED: Row = {
  message: 'WhatsApp is limiting how fast this number can send. The message will be retried.',
  channelState: 'unchanged',
  retry: 'backoff',
};

const template = (message: string): Row => ({ message, channelState: 'unchanged', retry: 'no' });

export const WHATSAPP_ERROR_TABLE: Readonly<Record<number, Row>> = {
  131047: {
    message:
      "More than 24 hours have passed since the customer's last message. Send an approved template instead.",
    channelState: 'unchanged',
    retry: 'no',
  },
  131026: {
    message:
      'WhatsApp could not deliver this message. The number may not use WhatsApp, or the customer has not accepted the latest terms.',
    channelState: 'unchanged',
    retry: 'no',
  },
  131048: {
    message:
      'Too many messages were marked as spam or not delivered recently. Slow down and try again later.',
    channelState: 'unchanged',
    retry: 'later',
  },
  131056: {
    message: 'Too many messages to this customer in a short time. Wait a moment and try again.',
    channelState: 'unchanged',
    retry: 'later',
  },
  130429: RATE_LIMITED,
  80007: RATE_LIMITED,
  4: RATE_LIMITED,
  132000: template(
    'The number of variables does not match the template. Fill in every variable the template expects and try again.',
  ),
  132001: template(
    'This template does not exist in this language, or it is not approved yet. Choose another template.',
  ),
  132005: template(
    'The message is too long once the variables are filled in. Shorten the variables and try again.',
  ),
  132007: template(
    'WhatsApp found the filled-in template against its policies. Change the variables or choose another template.',
  ),
  132012: template(
    'A variable is in the wrong format for this template (for example a date or an amount). Check the variables and try again.',
  ),
  132015: template(
    'This template is paused by WhatsApp because of low quality. Choose another template.',
  ),
  132016: template(
    'This template was disabled by WhatsApp because of repeated low quality. Choose another template.',
  ),
  190: {
    message:
      'The connection to WhatsApp has expired. An Owner or Admin needs to reconnect the channel.',
    channelState: 'needs_attention',
    retry: 'no',
  },
  // M1-26: a removed permission or a locked account also needs an Owner or Admin.
  200: {
    message:
      'WhatsApp no longer lets this app send for the business: a permission was removed. An Owner or Admin needs to reconnect the channel.',
    channelState: 'needs_attention',
    retry: 'no',
  },
  131031: {
    message:
      'Meta has locked this WhatsApp Business Account. An Owner or Admin needs to check WhatsApp Manager, then reconnect.',
    channelState: 'needs_attention',
    retry: 'no',
  },
};

/** No answer in time, or the network failed: always worth retrying with backoff. */
export const TIMEOUT_ERROR: MappedChannelError = {
  code: 0,
  message: 'WhatsApp did not answer in time. The message will be retried.',
  channelState: 'unchanged',
  retry: 'backoff',
};

/** Map a Meta error code (from a send or a `failed` status) to what the agent sees. */
export function mapWhatsAppErrorCode(code: number): MappedChannelError {
  const row = WHATSAPP_ERROR_TABLE[code];
  if (row) return { code, ...row };
  return {
    code,
    message: `WhatsApp refused this message (error ${code}). Try again, or contact support if it keeps happening.`,
    channelState: 'unchanged',
    retry: 'once',
  };
}

/** A send that WhatsApp refused or did not answer; carries the mapped error. */
export class ChannelSendError extends Error {
  readonly error: MappedChannelError;
  /** Meta's trace id, for support (never a token). */
  readonly fbtraceId: string | undefined;

  constructor(error: MappedChannelError, options: { cause?: unknown; fbtraceId?: string } = {}) {
    super(error.message, { cause: options.cause });
    this.name = 'ChannelSendError';
    this.error = error;
    this.fbtraceId = options.fbtraceId;
  }

  get retryable(): boolean {
    return this.error.retry === 'backoff' || this.error.retry === 'once';
  }
}

/** How a channel words its errors (WhatsApp by default; Messenger and Instagram in M1-25). */
export interface SendErrorMapping {
  map: (code: number, subcode: number | undefined) => MappedChannelError;
  timeout: MappedChannelError;
}

const WHATSAPP_MAPPING: SendErrorMapping = {
  map: (code) => mapWhatsAppErrorCode(code),
  timeout: TIMEOUT_ERROR,
};

/** Turn anything a Graph call threw into a `ChannelSendError`. */
export function toChannelSendError(
  error: unknown,
  mapping: SendErrorMapping = WHATSAPP_MAPPING,
): ChannelSendError {
  if (error instanceof ChannelSendError) return error;
  if (error instanceof GraphTimeoutError || error instanceof GraphNetworkError) {
    return new ChannelSendError(mapping.timeout, { cause: error });
  }
  if (error instanceof MetaApiError) {
    return new ChannelSendError(mapping.map(error.code, error.subcode), {
      cause: error,
      fbtraceId: error.fbtraceId,
    });
  }
  return new ChannelSendError(mapping.map(0, undefined), { cause: error });
}
