import type { MappedChannelError, MessagingChannel } from '@setubandh/shared';
import type { SendErrorMapping } from '../whatsapp/errors';

// Messenger and Instagram send errors in plain words (M1-25; requirements §10.5). One typed
// table, a test per row. M1-26 acts on `channelState`. Codes from Meta's Messenger Platform
// error reference (verify the full current list when the Meta app exists).

type Row = Omit<MappedChannelError, 'code'>;
const APP: Record<MessagingChannel, string> = { messenger: 'Messenger', instagram: 'Instagram' };

const rows = (app: string): Record<number, Row> => {
  const rateLimited: Row = {
    message: `${app} is limiting how fast this Page can send. Try again in a few minutes.`,
    channelState: 'unchanged',
    retry: 'backoff',
  };
  const reconnect: Row = {
    message: `The connection to ${app} has expired or lost its permission. An Owner or Admin needs to reconnect the channel.`,
    channelState: 'needs_attention',
    retry: 'no',
  };
  return {
    10: {
      message:
        "More than 24 hours have passed since the customer's last message. The customer has to write first.",
      channelState: 'unchanged',
      retry: 'no',
    },
    551: {
      message: `${app} could not deliver this message. The customer is not available right now: they may have blocked the Page or deleted their account.`,
      channelState: 'unchanged',
      retry: 'no',
    },
    4: rateLimited,
    17: rateLimited,
    32: rateLimited,
    613: rateLimited,
    1200: {
      message: `${app} could not send this message just now. Try again in a few minutes.`,
      channelState: 'unchanged',
      retry: 'backoff',
    },
    190: reconnect,
    200: reconnect,
    230: reconnect,
  };
};

const TABLES: Record<MessagingChannel, Record<number, Row>> = {
  messenger: rows(APP.messenger),
  instagram: rows(APP.instagram),
};

/** Map a Meta error from a Messenger or Instagram send to what the agent sees. */
export function mapMessagingErrorCode(channel: MessagingChannel, code: number): MappedChannelError {
  const row = TABLES[channel][code];
  if (row) return { code, ...row };
  return {
    code,
    message: `${APP[channel]} refused this message (error ${code}). Try again, or contact support if it keeps happening.`,
    channelState: 'unchanged',
    retry: 'once',
  };
}

export function messagingErrorMapping(channel: MessagingChannel): SendErrorMapping {
  return {
    map: (code) => mapMessagingErrorCode(channel, code),
    timeout: {
      code: 0,
      message: `${APP[channel]} did not answer in time. Try again in a few minutes.`,
      channelState: 'unchanged',
      retry: 'backoff',
    },
  };
}
