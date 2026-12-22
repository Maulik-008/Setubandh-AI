import { legalInfoResponseSchema } from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

registerRoute({
  method: 'get',
  path: '/v1/legal',
  tags: ['legal'],
  summary: 'Legal version and the operator details shown on the legal pages (M1-32)',
  responses: {
    200: {
      description: 'Legal details',
      content: { 'application/json': { schema: legalInfoResponseSchema } },
    },
  },
});
