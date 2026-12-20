import {
  markNotificationsReadSchema,
  notificationListQuerySchema,
  notificationListSchema,
  notificationPreferencesResponseSchema,
  updateNotificationPreferenceSchema,
  z,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

const headers = z.object({ 'x-workspace-id': z.uuid() });

registerRoute({
  method: 'get',
  path: '/v1/notifications',
  tags: ['notifications'],
  summary: 'Your notifications in this workspace, newest first, with the unread count',
  request: { headers, query: notificationListQuerySchema },
  responses: {
    200: {
      description: 'A page of notifications',
      content: { 'application/json': { schema: notificationListSchema } },
    },
  },
});
registerRoute({
  method: 'post',
  path: '/v1/notifications/read',
  tags: ['notifications'],
  summary: 'Mark some of your notifications, or all of them, as read',
  request: {
    headers,
    body: { content: { 'application/json': { schema: markNotificationsReadSchema } } },
  },
  responses: {
    200: {
      description: 'Unread count after the change',
      content: {
        'application/json': { schema: z.object({ unreadCount: z.number().int().nonnegative() }) },
      },
    },
  },
});
const preferences = {
  description: 'Your switches per event and delivery channel, and the push public key',
  content: { 'application/json': { schema: notificationPreferencesResponseSchema } },
};
registerRoute({
  method: 'get',
  path: '/v1/me/notification-preferences',
  tags: ['notifications'],
  summary: 'Your notification switches in this workspace',
  request: { headers },
  responses: { 200: preferences },
});
registerRoute({
  method: 'put',
  path: '/v1/me/notification-preferences',
  tags: ['notifications'],
  summary: 'Turn one event on or off on one delivery channel (422 for a channel it does not have)',
  request: {
    headers,
    body: { content: { 'application/json': { schema: updateNotificationPreferenceSchema } } },
  },
  responses: { 200: preferences },
});
