import {
  adminAuditListSchema,
  adminAuditQuerySchema,
  adminChannelHealthSchema,
  adminIdParamsSchema,
  adminLoginRequestSchema,
  adminNoteRequestSchema,
  adminProfileSchema,
  adminReplayRequestSchema,
  adminReplayResponseSchema,
  adminSessionResponseSchema,
  adminSuspendRequestSchema,
  adminTenantDetailSchema,
  adminTenantListQuerySchema,
  adminTenantListSchema,
  adminWebhookDetailSchema,
  adminWebhookListQuerySchema,
  adminWebhookListSchema,
} from '@setubandh/shared';
import { registerRoute } from '../../core/openapi';

// Admin lite (M1-30): the admin realm, outside /v1, with its own token (audience setubandh-admin).
const json = <S>(schema: S, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <S>(schema: S) => ({ content: { 'application/json': { schema } } });
const tags = ['admin'];

registerRoute({
  method: 'post',
  path: '/admin/auth/login',
  tags,
  summary: 'Sign in as a platform admin: email, password and a TOTP code, always',
  request: { body: body(adminLoginRequestSchema) },
  responses: { 200: json(adminSessionResponseSchema, 'Access token; refresh cookie set') },
});
registerRoute({
  method: 'post',
  path: '/admin/auth/refresh',
  tags,
  summary: 'Rotate the admin session (12-hour cap from sign-in)',
  responses: { 200: json(adminSessionResponseSchema, 'New access token; cookie rotated') },
});
registerRoute({
  method: 'post',
  path: '/admin/auth/logout',
  tags,
  summary: 'End the admin session',
  responses: { 204: { description: 'Signed out' } },
});
registerRoute({
  method: 'get',
  path: '/admin/me',
  tags,
  summary: 'The signed-in admin',
  responses: { 200: json(adminProfileSchema, 'The admin and their role') },
});
registerRoute({
  method: 'get',
  path: '/admin/tenants',
  tags,
  summary: 'Workspaces, newest first, with members, channels and recent messages',
  request: { query: adminTenantListQuerySchema },
  responses: { 200: json(adminTenantListSchema, 'A page of workspaces') },
});
registerRoute({
  method: 'get',
  path: '/admin/tenants/{id}',
  tags,
  summary: 'One workspace: members, channels with health, note and recent admin actions',
  request: { params: adminIdParamsSchema },
  responses: { 200: json(adminTenantDetailSchema, 'The workspace') },
});
for (const action of ['suspend', 'unsuspend'] as const) {
  registerRoute({
    method: 'post',
    path: `/admin/tenants/{id}/${action}`,
    tags,
    summary:
      action === 'suspend'
        ? 'Suspend a workspace: sending stops, sign-in and inbound continue (409 if suspended)'
        : 'Unsuspend a workspace, restoring its previous status (409 if not suspended)',
    request: { params: adminIdParamsSchema, body: body(adminSuspendRequestSchema) },
    responses: { 200: json(adminTenantDetailSchema, 'The workspace after the change') },
  });
}
registerRoute({
  method: 'put',
  path: '/admin/tenants/{id}/note',
  tags,
  summary: 'Set the internal note only admins see',
  request: { params: adminIdParamsSchema, body: body(adminNoteRequestSchema) },
  responses: { 200: json(adminTenantDetailSchema, 'The workspace after the change') },
});
registerRoute({
  method: 'get',
  path: '/admin/webhook-events',
  tags,
  summary: 'Stored Meta deliveries, newest first, without payloads',
  request: { query: adminWebhookListQuerySchema },
  responses: { 200: json(adminWebhookListSchema, 'A page of events') },
});
registerRoute({
  method: 'get',
  path: '/admin/webhook-events/{id}',
  tags,
  summary: 'One stored delivery with its payload',
  request: { params: adminIdParamsSchema },
  responses: { 200: json(adminWebhookDetailSchema, 'The event') },
});
registerRoute({
  method: 'post',
  path: '/admin/webhook-events/replay',
  tags,
  summary: 'Queue events again, by ids or a time range (422 past 500 events)',
  request: { body: body(adminReplayRequestSchema) },
  responses: { 202: json(adminReplayResponseSchema, 'How many events were queued') },
});
registerRoute({
  method: 'get',
  path: '/admin/channels/health',
  tags,
  summary: 'Channels that need attention, across workspaces',
  responses: { 200: json(adminChannelHealthSchema, 'Channels with their issues') },
});
registerRoute({
  method: 'get',
  path: '/admin/audit-logs',
  tags,
  summary: 'Every admin action with its reason, newest first',
  request: { query: adminAuditQuerySchema },
  responses: { 200: json(adminAuditListSchema, 'A page of entries') },
});
