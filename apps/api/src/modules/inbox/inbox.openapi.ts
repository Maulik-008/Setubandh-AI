import { attachmentParamsSchema, attachmentUrlResponseSchema, z } from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } });

registerRoute({
  method: 'get',
  path: '/v1/attachments/{id}',
  tags: ['inbox'],
  summary:
    'Get a signed URL (5 minutes) for the media of a message; 409 MEDIA_NOT_READY until it is stored',
  request: { headers: z.object({ 'x-workspace-id': z.uuid() }), params: attachmentParamsSchema },
  responses: { 200: { description: 'Media URL', ...json(attachmentUrlResponseSchema) } },
});
