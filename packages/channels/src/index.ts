/** @setubandh/channels: Meta channel adapters: WhatsApp, Messenger, Instagram (send, parse, normalise). */
export const PACKAGE_NAME = '@setubandh/channels';
export { constantTimeEquals, isValidMetaSignature, metaSignature } from './meta/signature';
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
