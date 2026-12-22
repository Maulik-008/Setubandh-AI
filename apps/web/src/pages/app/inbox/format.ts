/**
 * The row's time, short and in the reader's locale: "2:05 pm" or "14:05" today, "Mon" within the week,
 * "12 Dec" this year, "12 Dec 2025" before.
 */
export function formatActivity(iso: string, now: Date, locale?: string): string {
  const at = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (at >= startOfToday) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at);
  }
  const sixDaysAgo = new Date(startOfToday.getTime() - 6 * 86_400_000);
  if (at >= sixDaysAgo) return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(at);
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(at);
}
