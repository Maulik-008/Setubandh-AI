import { homeSummarySchema, z } from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

registerRoute({
  method: 'get',
  path: '/v1/home/summary',
  tags: ['home'],
  summary:
    "Today's numbers (5-minute rollup, null before the first), conversations waiting for a reply that you may see, and the setup checklist (null without channels.manage)",
  request: { headers: z.object({ 'x-workspace-id': z.uuid() }) },
  responses: {
    200: {
      description: 'Home summary',
      content: { 'application/json': { schema: homeSummarySchema } },
    },
  },
});
