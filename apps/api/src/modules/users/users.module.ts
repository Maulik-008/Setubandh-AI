import { Module } from '@nestjs/common';
import {
  deletePushSubscriptionSchema,
  meResponseSchema,
  pushSubscriptionSchema,
  updateMeRequestSchema,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const json = { content: { 'application/json': { schema: meResponseSchema } } };
registerRoute({
  method: 'get',
  path: '/v1/me',
  tags: ['users'],
  summary: 'The signed-in user',
  responses: { 200: { description: 'Me', ...json } },
});
registerRoute({
  method: 'patch',
  path: '/v1/me',
  tags: ['users'],
  summary: 'Update name, locale or avatar',
  request: { body: { content: { 'application/json': { schema: updateMeRequestSchema } } } },
  responses: { 200: { description: 'Updated', ...json } },
});

registerRoute({
  method: 'post',
  path: '/v1/me/push-subscriptions',
  tags: ['users'],
  summary: "Save this browser's push subscription (M1-29); an endpoint seen before moves to you",
  request: { body: { content: { 'application/json': { schema: pushSubscriptionSchema } } } },
  responses: { 204: { description: 'Saved' } },
});
registerRoute({
  method: 'delete',
  path: '/v1/me/push-subscriptions',
  tags: ['users'],
  summary: "Remove this browser's push subscription",
  request: { body: { content: { 'application/json': { schema: deletePushSubscriptionSchema } } } },
  responses: { 204: { description: 'Removed' } },
});

@Module({ controllers: [UsersController], providers: [UsersService], exports: [UsersService] })
export class UsersModule {}
