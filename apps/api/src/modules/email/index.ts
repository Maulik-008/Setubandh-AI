// Public entry of the email module: typed templates. Send them with MailerService (core/mailer).
// The templates live in `@setubandh/shared/email` (M1-26), so the worker renders the same ones.
export {
  channelNeedsAttention,
  escapeHtml,
  existingAccount,
  invitation,
  resetPassword,
  verifyEmail,
  type TemplatedEmail,
} from '@setubandh/shared/email';
