import {
  assignConversationRequestSchema,
  attachmentParamsSchema,
  attachmentUrlResponseSchema,
  conversationCountsQuerySchema,
  conversationCountsResponseSchema,
  conversationListItemSchema,
  conversationListQuerySchema,
  conversationListResponseSchema,
  conversationParamsSchema,
  createNoteRequestSchema,
  inboxTemplateListResponseSchema,
  noteListResponseSchema,
  noteSchema,
  messageListQuerySchema,
  messageParamsSchema,
  sendMessageRequestSchema,
  threadMessageSchema,
  updateConversationRequestSchema,
  messageListResponseSchema,
  z,
} from '@setubandh/shared';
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

const workspaceHeader = z.object({ 'x-workspace-id': z.uuid() });

registerRoute({
  method: 'get',
  path: '/v1/conversations',
  tags: ['inbox'],
  summary:
    'List conversations the member may see, newest activity first (views, channel filter, search, cursor pages)',
  request: { headers: workspaceHeader, query: conversationListQuerySchema },
  responses: { 200: { description: 'One page', ...json(conversationListResponseSchema) } },
});

registerRoute({
  method: 'get',
  path: '/v1/conversations/counts',
  tags: ['inbox'],
  summary: 'Conversation counts per view, for the conversations the member may see',
  request: { headers: workspaceHeader, query: conversationCountsQuerySchema },
  responses: { 200: { description: 'Counts', ...json(conversationCountsResponseSchema) } },
});

registerRoute({
  method: 'post',
  path: '/v1/conversations/{id}/read',
  tags: ['inbox'],
  summary: 'Clear the unread count of a conversation (when it is opened)',
  request: { headers: workspaceHeader, params: conversationParamsSchema },
  responses: { 204: { description: 'Read' } },
});

registerRoute({
  method: 'get',
  path: '/v1/conversations/{id}',
  tags: ['inbox'],
  summary: 'One conversation, as a list row; 404 when the member may not see it',
  request: { headers: workspaceHeader, params: conversationParamsSchema },
  responses: { 200: { description: 'Conversation', ...json(conversationListItemSchema) } },
});

registerRoute({
  method: 'get',
  path: '/v1/conversations/{id}/messages',
  tags: ['inbox'],
  summary: 'The thread, newest first, with sender, delivery status and stored media',
  request: {
    headers: workspaceHeader,
    params: conversationParamsSchema,
    query: messageListQuerySchema,
  },
  responses: { 200: { description: 'One page', ...json(messageListResponseSchema) } },
});

registerRoute({
  method: 'post',
  path: '/v1/conversations/{id}/messages',
  tags: ['inbox'],
  summary:
    'Reply with text and/or an uploaded file. Stored as queued and sent by the worker; the same Idempotency-Key within 24 hours returns the first message (200)',
  request: {
    headers: workspaceHeader.extend({ 'idempotency-key': z.string().min(8).max(100) }),
    params: conversationParamsSchema,
    body: { content: { 'application/json': { schema: sendMessageRequestSchema } } },
  },
  responses: {
    201: { description: 'Queued', ...json(threadMessageSchema) },
    200: { description: 'Already sent with this key', ...json(threadMessageSchema) },
  },
});

registerRoute({
  method: 'post',
  path: '/v1/conversations/{id}/messages/{messageId}/retry',
  tags: ['inbox'],
  summary: 'Send a failed message again; 409 when it has not failed',
  request: { headers: workspaceHeader, params: messageParamsSchema },
  responses: { 200: { description: 'Queued again', ...json(threadMessageSchema) } },
});

registerRoute({
  method: 'get',
  path: '/v1/conversations/{id}/notes',
  tags: ['inbox'],
  summary: 'Private notes on a conversation, oldest first (the newest 500)',
  request: { headers: workspaceHeader, params: conversationParamsSchema },
  responses: { 200: { description: 'Notes', ...json(noteListResponseSchema) } },
});

registerRoute({
  method: 'post',
  path: '/v1/conversations/{id}/notes',
  tags: ['inbox'],
  summary:
    'Add a private note (never sent to the customer); each mentioned member who can see the conversation is notified',
  request: {
    headers: workspaceHeader,
    params: conversationParamsSchema,
    body: { content: { 'application/json': { schema: createNoteRequestSchema } } },
  },
  responses: { 201: { description: 'Note', ...json(noteSchema) } },
});

registerRoute({
  method: 'get',
  path: '/v1/conversations/{id}/templates',
  tags: ['inbox'],
  summary:
    "Approved WhatsApp templates of the conversation's channel, with their variables and whether the inbox can send them (M1-22)",
  request: { headers: workspaceHeader, params: conversationParamsSchema },
  responses: { 200: { description: 'Templates', ...json(inboxTemplateListResponseSchema) } },
});

registerRoute({
  method: 'patch',
  path: '/v1/conversations/{id}',
  tags: ['inbox'],
  summary:
    'Resolve or reopen a conversation (inbox.resolve, M1-23); writes a system event. 409 CONFLICT when the customer already has another open conversation on the channel',
  request: {
    headers: workspaceHeader,
    params: conversationParamsSchema,
    body: json(updateConversationRequestSchema),
  },
  responses: { 200: { description: 'Conversation', ...json(conversationListItemSchema) } },
});

registerRoute({
  method: 'post',
  path: '/v1/conversations/{id}/assign',
  tags: ['inbox'],
  summary:
    'Assign to a member or unassign (null) (M1-23). Agents assign only themselves and unassign only themselves (403); assigning someone else notifies them. 422 when the member is not active',
  request: {
    headers: workspaceHeader,
    params: conversationParamsSchema,
    body: json(assignConversationRequestSchema),
  },
  responses: { 200: { description: 'Conversation', ...json(conversationListItemSchema) } },
});
