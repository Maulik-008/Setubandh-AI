import type { ChannelType } from './channels';

// The messaging window (M1-22; requirements FR-INBOX-14, 15, §10.6). WhatsApp, Messenger and
// Instagram all allow free-form replies for 24 hours after the customer's last message. The worker
// moves `window_expires_at` on every inbound message; the API enforces this rule and the UI follows it.

/** 24 hours, the window every MVP 1 channel uses. */
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Under this, the header chip turns amber (plan §4.4). */
export const WINDOW_WARNING_MS = 2 * 60 * 60 * 1000;

export interface WindowSubject {
  channelType: ChannelType;
  /** ISO string or Date; null until the customer has written. */
  windowExpiresAt: string | Date | null;
}

export interface WindowState {
  open: boolean;
  expiresAt: Date | null;
  /** Positive while open, negative (time since closing) once closed; null with no window yet. */
  msLeft: number | null;
}

export function windowState(subject: WindowSubject, now: Date = new Date()): WindowState {
  if (!subject.windowExpiresAt) return { open: false, expiresAt: null, msLeft: null };
  const expiresAt = new Date(subject.windowExpiresAt);
  const msLeft = expiresAt.getTime() - now.getTime();
  return { open: msLeft > 0, expiresAt, msLeft };
}

/** Whether a free-form reply (text or a file) may be sent now. Templates are allowed either way. */
export function canSendFreeform(subject: WindowSubject, now: Date = new Date()): boolean {
  return windowState(subject, now).open;
}

/** Only WhatsApp can restart a chat with a template (Messenger's tags are P1, FR-INBOX-15). */
export const channelHasTemplates = (channelType: ChannelType): boolean =>
  channelType === 'whatsapp';
