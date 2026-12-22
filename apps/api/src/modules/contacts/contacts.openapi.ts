import {
  contactParamsSchema,
  contactResponseSchema,
  updateContactRequestSchema,
  z,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } });
const headers = z.object({ 'x-workspace-id': z.uuid() });

registerRoute({
  method: 'get',
  path: '/v1/contacts/{id}',
  tags: ['contacts'],
  summary:
    'A contact with its identities, tags, first seen and the conversations you may see; 404 without a visible conversation',
  request: { headers, params: contactParamsSchema },
  responses: { 200: { description: 'Contact', ...json(contactResponseSchema) } },
});

registerRoute({
  method: 'patch',
  path: '/v1/contacts/{id}',
  tags: ['contacts'],
  summary:
    'Change the name and/or tags (contacts.edit); a saved name is no longer replaced by WhatsApp',
  request: { headers, params: contactParamsSchema, body: json(updateContactRequestSchema) },
  responses: { 200: { description: 'Contact', ...json(contactResponseSchema) } },
});
