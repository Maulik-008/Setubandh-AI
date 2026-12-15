import { metaVerifyQuerySchema, z } from '@setubandh/shared';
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
