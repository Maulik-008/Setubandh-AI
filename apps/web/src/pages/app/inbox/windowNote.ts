import {
  canSendFreeform,
  WINDOW_WARNING_MS,
  windowState,
  type WindowSubject,
} from '@setubandh/shared';
import type { TFunction } from 'i18next';
import { windowSpan } from './thread/useWindow';

/**
 * What a row says in words about the 24-hour window its ring draws (M1-22): closed, "45 min left"
 * under two hours, nothing while there is plenty of time.
 */
export function windowNote(
  subject: WindowSubject,
  now: Date,
  t: TFunction,
): { closed: boolean; soon: string | null } {
  const { msLeft } = windowState(subject, now);
  const isSoon = msLeft !== null && msLeft > 0 && msLeft < WINDOW_WARNING_MS;
  if (!isSoon) return { closed: !canSendFreeform(subject, now), soon: null };
  const { unit, count } = windowSpan(msLeft);
  return {
    closed: false,
    soon: t('inbox.window.left', { amount: t(`inbox.window.${unit}`, { count }) }),
  };
}
