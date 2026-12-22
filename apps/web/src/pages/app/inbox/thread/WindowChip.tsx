import { Badge } from '@astryxdesign/core/Badge';
import { WINDOW_WARNING_MS, type WindowState } from '@setubandh/shared';
import { CATEGORY_BADGE_VARIANT } from '@setubandh/ui';
import { useTranslation } from 'react-i18next';
import { windowSpan } from './useWindow';

/**
 * The 24-hour window in the thread header (M1-22; FR-INBOX-14, §13): time left, amber under two
 * hours, coral once closed. The words say the state, so colour is never the only signal, and the
 * exact end time is part of the accessible text.
 */
export function WindowChip({ state }: { state: WindowState }) {
  const { t, i18n } = useTranslation();
  if (!state.expiresAt || state.msLeft === null) {
    return <Badge variant={CATEGORY_BADGE_VARIANT.coral} label={t('inbox.window.notStarted')} />;
  }
  const span = windowSpan(state.msLeft);
  const amount = t(`inbox.window.${span.unit}`, { count: span.count });
  const at = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(state.expiresAt);
  const soon = state.open && state.msLeft < WINDOW_WARNING_MS;
  return (
    <span className="inline-flex items-center" data-testid="window-chip">
      <Badge
        variant={
          !state.open
            ? CATEGORY_BADGE_VARIANT.coral
            : soon
              ? CATEGORY_BADGE_VARIANT.amber
              : CATEGORY_BADGE_VARIANT.emerald
        }
        label={
          state.open ? t('inbox.window.left', { amount }) : t('inbox.window.closedAgo', { amount })
        }
      />
      <span className="sr-only">
        {state.open ? t('inbox.window.endsAt', { at }) : t('inbox.window.closedAt', { at })}
      </span>
    </span>
  );
}
