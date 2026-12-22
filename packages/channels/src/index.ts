/** @setubandh/channels: Meta channel adapters: WhatsApp, Messenger, Instagram (send, parse, normalise). */
export const PACKAGE_NAME = '@setubandh/channels';
export {
  constantTimeEquals,
  isValidMetaSignature,
  metaSignature,
  parseSignedRequest,
  signRequest,
  type SignedRequest,
} from './meta/signature';
export { summariseMetaDelivery, type MetaDeliverySummary } from './meta/asset-ids';
export {
  GraphClient,
  GraphNetworkError,
  GraphTimeoutError,
  MetaApiError,
  type GraphClientOptions,
  type GraphRequest,
} from './meta/graph';
export {
  CONNECT_STEPS,
  exchangeCode,
  getPhoneNumberDetails,
  listMessageTemplates,
  registerPhoneNumber,
  subscribeApp,
  type ConnectStep,
  type MessageTemplate,
  type PhoneNumberDetails,
} from './whatsapp/onboarding';
export { describeConnectError } from './whatsapp/connect-errors';
export {
  exchangeLongLivedUserToken,
  FACEBOOK_CONNECT_STEPS,
  listManagedPages,
  PAGE_SUBSCRIBED_FIELDS,
  subscribePage,
  type FacebookConnectStep,
  type ManagedPage,
} from './meta/pages';
export { describeFacebookConnectError } from './meta/page-connect-errors';
export { parseWhatsAppWebhook } from './whatsapp/parse';
export { parseInstagramWebhook, parseMessengerWebhook } from './meta/messaging-parse';
export { mapMessagingErrorCode, messagingErrorMapping } from './meta/messaging-errors';
export {
  INSTAGRAM_MEDIA_KINDS,
  MetaMessagingSender,
  type MessagingMedia,
  type MessagingMediaKind,
  type MessagingProfile,
} from './meta/messaging-sender';
export {
  ChannelSendError,
  mapWhatsAppErrorCode,
  TIMEOUT_ERROR,
  toChannelSendError,
  WHATSAPP_ERROR_TABLE,
  type SendErrorMapping,
} from './whatsapp/errors';
export {
  WhatsAppSender,
  type WhatsAppMedia,
  type WhatsAppMediaKind,
  type WhatsAppTemplate,
} from './whatsapp/sender';
export {
  downloadMetaCdnMedia,
  downloadWhatsAppMedia,
  MediaChecksumError,
  MediaTooLargeError,
  type DownloadedMedia,
  type DownloadMediaOptions,
} from './whatsapp/media';
export { createSecretBox, type SecretBox } from './crypto/secret-box';
export {
  openPageCredentials,
  openWhatsappCredentials,
  pageCredentialsSchema,
  sealPageCredentials,
  type PageCredentials,
  sealWhatsappCredentials,
  whatsappCredentialsSchema,
  type WhatsappCredentials,
} from './crypto/credentials';
/** The window rule (M1-22). It lives in shared so the web app can use it too. */
export { canSendFreeform, windowState } from '@setubandh/shared';
export {
  debugToken,
  REQUIRED_SCOPE,
  sendFailureReason,
  tokenProblem,
  unsubscribeApp,
  unsubscribePage,
  type TokenHealth,
} from './meta/health';
