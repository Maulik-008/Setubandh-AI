import { GraphNetworkError, GraphTimeoutError, MetaApiError } from './graph';
import type { FacebookConnectStep } from './pages';

// Plain-language reasons for a failed Facebook or Instagram connect (M1-24). Nothing is stored
// when one of these is shown, so every message says so.

const STEP_LABEL: Record<FacebookConnectStep, string> = {
  exchange: 'signing in to Facebook',
  extend: 'keeping the Facebook sign-in',
  pages: 'reading your Pages',
  subscribe: 'subscribing to incoming messages',
};

const NOTHING_SAVED = 'Nothing was saved.';
const SIGN_IN_AGAIN = 'The Facebook sign-in has expired. Connect again.';
const ALLOW_ALL =
  'Facebook did not allow access to this Page. Connect again and allow every permission in the popup; you need full control of the Page, or the Messages task.';
const LIMITED = 'Meta is limiting requests right now. Wait a minute, then connect again.';

/** Meta code (optionally `code:step`) → what the person should do next. */
const BY_CODE: Record<string, string> = {
  '100:exchange': SIGN_IN_AGAIN,
  '190:exchange': SIGN_IN_AGAIN,
  '190': SIGN_IN_AGAIN,
  '10': ALLOW_ALL,
  '200': ALLOW_ALL,
  '210': ALLOW_ALL,
  '230': ALLOW_ALL,
  '4': LIMITED,
  '17': LIMITED,
  '32': LIMITED,
  '613': LIMITED,
};

/** The message shown to the person, and safe facts for the response details. */
export function describeFacebookConnectError(
  step: FacebookConnectStep,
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
