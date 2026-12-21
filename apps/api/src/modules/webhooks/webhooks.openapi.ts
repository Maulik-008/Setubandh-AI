import {
  dataDeletionCallbackResponseSchema,
  dataDeletionStatusResponseSchema,
  metaVerifyQuerySchema,
  z,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

registerRoute({
  method: 'get',
  path: '/webhooks/meta',
  tags: ['webhooks'],
  summary: "Meta's subscription check: answers hub.challenge as plain text when the token matches",
  request: { query: metaVerifyQuerySchema },
  responses: {
    200: { description: 'The challenge', content: { 'text/plain': { schema: z.string() } } },
  },
});
registerRoute({
  method: 'post',
  path: '/webhooks/meta',
  tags: ['webhooks'],
  summary:
    'Meta delivery: X-Hub-Signature-256 is checked on the raw body, then the event is stored and queued',
  request: {
    headers: z.object({ 'x-hub-signature-256': z.string() }),
    body: { content: { 'application/json': { schema: z.object({}).loose() } } },
  },
  responses: { 200: { description: 'Stored and queued (empty body)' } },
});
registerRoute({
  method: 'post',
  path: '/webhooks/meta/data-deletion',
  tags: ['webhooks'],
  summary:
    "Meta's data deletion callback: verifies signed_request, stores the request and queues the deletion",
  request: {
    body: {
      content: {
        'application/x-www-form-urlencoded': {
          schema: z.object({ signed_request: z.string() }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Where the person can check the status, and the code',
      content: { 'application/json': { schema: dataDeletionCallbackResponseSchema } },
    },
  },
});
registerRoute({
  method: 'get',
  path: '/v1/data-deletion/{code}',
  tags: ['webhooks'],
  summary: 'The status of a data deletion request, by its confirmation code (public, rate limited)',
  request: { params: z.object({ code: z.string() }) },
  responses: {
    200: {
      description: 'The request',
      content: { 'application/json': { schema: dataDeletionStatusResponseSchema } },
    },
  },
});
