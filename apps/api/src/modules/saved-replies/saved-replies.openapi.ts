import {
  createSavedReplyRequestSchema,
  savedReplyListResponseSchema,
  savedReplyParamsSchema,
  savedReplySchema,
  updateSavedReplyRequestSchema,
  z,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } });
const headers = z.object({ 'x-workspace-id': z.uuid() });

registerRoute({
  method: 'get',
  path: '/v1/canned-responses',
  tags: ['saved-replies'],
  summary: 'The shared saved replies and your own, by shortcut',
  request: { headers },
  responses: { 200: { description: 'Saved replies', ...json(savedReplyListResponseSchema) } },
});

registerRoute({
  method: 'post',
  path: '/v1/canned-responses',
  tags: ['saved-replies'],
  summary:
    'Create a saved reply: shared needs saved_replies.manage_shared, personal saved_replies.manage_own; 409 for a shortcut already used in that scope',
  request: { headers, body: json(createSavedReplyRequestSchema) },
  responses: { 201: { description: 'Saved reply', ...json(savedReplySchema) } },
});

registerRoute({
  method: 'patch',
  path: '/v1/canned-responses/{id}',
  tags: ['saved-replies'],
  summary: 'Change the shortcut or text of a saved reply you may manage',
  request: { headers, params: savedReplyParamsSchema, body: json(updateSavedReplyRequestSchema) },
  responses: { 200: { description: 'Saved reply', ...json(savedReplySchema) } },
});

registerRoute({
  method: 'delete',
  path: '/v1/canned-responses/{id}',
  tags: ['saved-replies'],
  summary: 'Delete a saved reply you may manage',
  request: { headers, params: savedReplyParamsSchema },
  responses: { 204: { description: 'Deleted' } },
});
