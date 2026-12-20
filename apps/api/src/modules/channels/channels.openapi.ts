import {
  channelHealthResponseSchema,
  channelListResponseSchema,
  channelParamsSchema,
  channelResponseSchema,
  embeddedSignupRequestSchema,
  facebookConfigResponseSchema,
  facebookConnectRequestSchema,
  facebookConnectResponseSchema,
  facebookPagesRequestSchema,
  facebookPagesResponseSchema,
  whatsappConfigResponseSchema,
  z,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } });
const workspaceHeader = z.object({ 'x-workspace-id': z.uuid() });

registerRoute({
  method: 'get',
  path: '/v1/channels',
  tags: ['channels'],
  summary: 'Channels of this workspace (allowlisted fields; never credentials)',
  request: { headers: workspaceHeader },
  responses: { 200: { description: 'Channels', ...json(channelListResponseSchema) } },
});
registerRoute({
  method: 'get',
  path: '/v1/channels/whatsapp/config',
  tags: ['channels'],
  summary: 'Public ids for the WhatsApp Embedded Signup popup (channels.manage)',
  request: { headers: workspaceHeader },
  responses: { 200: { description: 'Config', ...json(whatsappConfigResponseSchema) } },
});
registerRoute({
  method: 'post',
  path: '/v1/channels/whatsapp/embedded-signup',
  tags: ['channels'],
  summary:
    'Connect WhatsApp: exchange the code, register, subscribe, read details, sync templates, then store (verified email, channels.manage). 409 PLAN_LIMIT_REACHED or CONFLICT; 502 CHANNEL_CONNECT_FAILED',
  request: { headers: workspaceHeader, body: json(embeddedSignupRequestSchema) },
  responses: { 201: { description: 'Connected', ...json(channelResponseSchema) } },
});
registerRoute({
  method: 'get',
  path: '/v1/channels/facebook/config',
  tags: ['channels'],
  summary: 'Public ids for Facebook Login for Business (Pages and Instagram; channels.manage)',
  request: { headers: workspaceHeader },
  responses: { 200: { description: 'Config', ...json(facebookConfigResponseSchema) } },
});
registerRoute({
  method: 'post',
  path: '/v1/channels/facebook/pages',
  tags: ['channels'],
  summary:
    'Exchange the Facebook Login code and list the Pages, their Instagram accounts and states; tokens stay on the server (verified email, channels.manage). 502 CHANNEL_CONNECT_FAILED',
  request: { headers: workspaceHeader, body: json(facebookPagesRequestSchema) },
  responses: { 200: { description: 'Pages', ...json(facebookPagesResponseSchema) } },
});
registerRoute({
  method: 'post',
  path: '/v1/channels/facebook/connect',
  tags: ['channels'],
  summary:
    'Connect the chosen Pages (Messenger) and Instagram accounts: subscribe each Page, then store (verified email, channels.manage). 422 expired session; 409 PLAN_LIMIT_REACHED or CONFLICT; 502 CHANNEL_CONNECT_FAILED',
  request: { headers: workspaceHeader, body: json(facebookConnectRequestSchema) },
  responses: { 201: { description: 'Connected', ...json(facebookConnectResponseSchema) } },
});
registerRoute({
  method: 'get',
  path: '/v1/channels/{id}/health',
  tags: ['channels'],
  summary: 'Health of one channel: status, reason, last message, token expiry, last check (M1-26)',
  request: { headers: workspaceHeader, params: channelParamsSchema },
  responses: { 200: { description: 'Health', ...json(channelHealthResponseSchema) } },
});
registerRoute({
  method: 'delete',
  path: '/v1/channels/{id}',
  tags: ['channels'],
  summary:
    'Disconnect a channel: routes removed, Meta webhooks unsubscribed (best effort), history kept read-only (channels.manage, M1-26)',
  request: { headers: workspaceHeader, params: channelParamsSchema },
  responses: { 200: { description: 'Disconnected', ...json(channelResponseSchema) } },
});
