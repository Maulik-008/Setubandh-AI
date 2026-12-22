import type { TFunction } from 'i18next';

/**
 * "under 1 min", "12 min", "2 h", "1 h 20 min", "1 d 3 h", "41 d" (M1-28 median first reply and
 * wait pills): two units at most, and only days once a wait passes a week.
 */
export function formatDuration(seconds: number, t: TFunction): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return t('home.duration.underMinute');
  if (minutes < 60) return t('home.duration.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const m = minutes % 60;
    return m === 0
      ? t('home.duration.hours', { count: hours })
      : t('home.duration.hoursMinutes', { h: hours, m });
  }
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return days >= 7 || h === 0
    ? t('home.duration.days', { count: days })
    : t('home.duration.daysHours', { d: days, h });
}
