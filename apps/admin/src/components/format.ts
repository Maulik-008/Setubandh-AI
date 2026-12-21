const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' });
const number = new Intl.NumberFormat('en-IN');

export const formatDateTime = (iso: string | null) =>
  iso ? dateTime.format(new Date(iso)) : 'Never';
export const formatDate = (iso: string) => date.format(new Date(iso));
export const formatNumber = (n: number) => number.format(n);
/** "past_due" → "Past due". */
export const humanize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');
const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};
/** Brand spelling for a channel type ("whatsapp" → "WhatsApp"). */
export const channelName = (type: string) => CHANNEL_NAMES[type] ?? humanize(type);
/** A picked day ("2027-03-01") as the end of that day in the admin's time zone, as an ISO time. */
export const endOfDay = (day: string) => new Date(`${day}T23:59:59.999`).toISOString();
/** Today in the admin's time zone, for date pickers that refuse past days. */
export const today = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};
