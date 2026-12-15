import { GraphNetworkError, GraphTimeoutError, MetaApiError } from '../meta/graph';
import type { ConnectStep } from './onboarding';

// Plain-language reasons for a failed WhatsApp connect (M1-16 spec: "Meta's error turned into
// plain language"). Nothing was stored when one of these is shown, so every message can say so.

const STEP_LABEL: Record<ConnectStep, string> = {
  exchange: 'signing in to your WhatsApp Business Account',
  register: 'registering the number',
  subscribe: 'subscribing to incoming messages',
  details: "reading the number's details",
  templates: 'loading your message templates',
};

const NOTHING_SAVED = 'Nothing was saved.';

/** Meta code (optionally `code:step`) → what the person should do next. */
const BY_CODE: Record<string, string> = {
  '133005':
    'This number already has a two-step verification PIN. Turn it off in WhatsApp Manager (Phone numbers › Two-step verification), then connect again.',
  '133006':
    'Meta has not finished verifying this number. Finish the code verification in the popup, then connect again.',
  '133010':
    'Meta has not finished verifying this number. Finish the code verification in the popup, then connect again.',
  '133015':
    'Meta limits how often a number can be registered. Wait up to an hour, then connect again.',
  '133016':
    'Meta limits how often a number can be registered. Wait up to an hour, then connect again.',
  '100:exchange': 'The sign-in from the popup has expired. Open the popup and connect again.',
  '190:exchange': 'The sign-in from the popup has expired. Open the popup and connect again.',
  '10': 'Your Facebook account did not allow access to this WhatsApp Business Account. Connect again and allow every permission in the popup.',
  '200':
    'Your Facebook account did not allow access to this WhatsApp Business Account. Connect again and allow every permission in the popup.',
  '4': 'Meta is limiting requests right now. Wait a minute, then connect again.',
  '80008': 'Meta is limiting requests right now. Wait a minute, then connect again.',
  '130429': 'Meta is limiting requests right now. Wait a minute, then connect again.',
};

/** The message shown to the person, and safe facts for the response details. */
export function describeConnectError(
  step: ConnectStep,
  error: unknown,
): { message: string; metaCode?: number; fbtraceId?: string } {
  if (error instanceof GraphTimeoutError || error instanceof GraphNetworkError) {
    return {
      message: `Meta did not answer while ${STEP_LABEL[step]}. ${NOTHING_SAVED} Try again.`,
    };
  }
  if (error instanceof MetaApiError) {
    const specific = BY_CODE[`${error.code}:${step}`] ?? BY_CODE[String(error.code)];
    const message = specific
      ? `${specific} ${NOTHING_SAVED}`
      : `Meta could not finish ${STEP_LABEL[step]} (error ${error.code}). ${NOTHING_SAVED} Try again, or contact support if it keeps happening.`;
    return { message, metaCode: error.code, fbtraceId: error.fbtraceId };
  }
  return { message: `Something went wrong while ${STEP_LABEL[step]}. ${NOTHING_SAVED} Try again.` };
}
