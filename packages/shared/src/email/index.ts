// Transactional email (M1-14): the layout and typed templates. Moved here from the API in M1-26 so
// the worker can send the channel-health email too. Import from `@setubandh/shared/email`.
export {
  channelNeedsAttention,
  existingAccount,
  invitation,
  resetPassword,
  verifyEmail,
  type Locale,
  type TemplatedEmail,
} from './templates';
export { escapeHtml, renderEmail, type RenderedEmail } from './layout';
