import type {
  AttachmentUrlResponse,
  ConversationCountsResponse,
  ConversationListItem,
  ConversationListResponse,
  ConversationView,
  CreateNoteRequest,
  InboxTemplateListResponse,
  MessageListResponse,
  Note,
  NoteListResponse,
  ThreadMessage,
  UploadUrlResponse,
} from '@setubandh/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { inboxKeys } from '../realtime/bind';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api, ApiError } from './client';

// The inbox list (M1-20). Every key starts with [workspaceId, 'conversations'], which realtime
// events mark stale (M1-19).

export interface InboxFilters {
  view: ConversationView;
  channelId?: string;
  q?: string;
}

const PAGE_SIZE = 50;

const listKey = (workspaceId: string | null, filters: InboxFilters) =>
  [...inboxKeys.conversations(workspaceId ?? ''), 'list', filters] as const;

function toQuery(filters: InboxFilters, cursor?: string): string {
  const params = new URLSearchParams({ view: filters.view, limit: String(PAGE_SIZE) });
  if (filters.channelId) params.set('channelId', filters.channelId);
  if (filters.q) params.set('q', filters.q);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

export function useConversations(filters: InboxFilters) {
  const { active } = useWorkspace();
  return useInfiniteQuery({
    queryKey: listKey(active?.id ?? null, filters),
    queryFn: ({ pageParam }) =>
      api<ConversationListResponse>(`/v1/conversations?${toQuery(filters, pageParam)}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!active,
    // Realtime keeps the list fresh; refetch on focus covers a socket that was asleep.
    refetchOnWindowFocus: true,
  });
}

export function useConversationCounts(channelId?: string) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [...inboxKeys.conversations(active?.id ?? ''), 'counts', channelId ?? null],
    queryFn: () =>
      api<ConversationCountsResponse>(
        `/v1/conversations/counts${channelId ? `?channelId=${channelId}` : ''}`,
      ),
    enabled: !!active,
    refetchOnWindowFocus: true,
  });
}

/** Opening a conversation clears its unread count, at once on screen and then on the server. */
export function useMarkRead() {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) =>
      api<void>(`/v1/conversations/${conversationId}/read`, { method: 'POST' }),
    // A list fetched while the read was in flight still holds the old count.
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: [...inboxKeys.conversations(active?.id ?? ''), 'list'],
      }),
    onMutate: (conversationId) => {
      queryClient.setQueriesData<InfiniteData<ConversationListResponse>>(
        { queryKey: [...inboxKeys.conversations(active?.id ?? ''), 'list'] },
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              data: page.data.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c)),
            })),
          },
      );
    },
  });
}

/** The open conversation's header. A list row, if one is loaded, shows at once. */
export function useConversation(conversationId: string | undefined) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  return useQuery({
    queryKey: [...inboxKeys.conversations(workspaceId), 'one', conversationId],
    queryFn: () => api<ConversationListItem>(`/v1/conversations/${conversationId}`),
    enabled: !!active && !!conversationId,
    placeholderData: () => {
      const lists = queryClient.getQueriesData<InfiniteData<ConversationListResponse>>({
        queryKey: [...inboxKeys.conversations(workspaceId), 'list'],
      });
      for (const [, data] of lists) {
        const found = data?.pages.flatMap((p) => p.data).find((c) => c.id === conversationId);
        if (found) return found;
      }
      return undefined;
    },
  });
}

/** The thread (M1-21): pages come newest first; older ones load on request. */
export function useThread(conversationId: string) {
  const { active } = useWorkspace();
  return useInfiniteQuery({
    queryKey: inboxKeys.thread(active?.id ?? '', conversationId),
    queryFn: ({ pageParam }) =>
      api<MessageListResponse>(
        `/v1/conversations/${conversationId}/messages?limit=${PAGE_SIZE}${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!active,
    refetchOnWindowFocus: true,
  });
}

/**
 * A short-lived signed URL for a message's media (M1-18). It is fetched when the media is shown
 * and kept a little less than its 5-minute life.
 */
export function useAttachmentUrl(attachmentId: string | null) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? '', 'attachments', attachmentId],
    queryFn: () => api<AttachmentUrlResponse>(`/v1/attachments/${attachmentId}`),
    enabled: !!active && !!attachmentId,
    staleTime: 4 * 60_000,
    gcTime: 4 * 60_000,
    refetchOnWindowFocus: false,
  });
}

// Replies (M1-21 slice 2). -------------------------------------------------------------------

/** Puts a message into the open thread's newest page, replacing an older copy of it. */
function upsertThreadMessage(
  data: InfiniteData<MessageListResponse> | undefined,
  message: ThreadMessage,
): InfiniteData<MessageListResponse> | undefined {
  if (!data) return data;
  const exists = data.pages.some((page) => page.data.some((m) => m.id === message.id));
  return {
    ...data,
    pages: data.pages.map((page, index) => {
      if (exists)
        return { ...page, data: page.data.map((m) => (m.id === message.id ? message : m)) };
      return index === 0 ? { ...page, data: [message, ...page.data] } : page;
    }),
  };
}

export interface SendInput {
  text?: string;
  fileId?: string;
  /** An approved WhatsApp template and its values, in the order the template lists them (M1-22). */
  template?: { id: string; variables: string[] };
  /** One key per message the agent means to send; reused when the same send is tried again. */
  idempotencyKey: string;
}

/** Sends a reply. The thread shows it (queued) as soon as the server has stored it. */
export function useSendMessage(conversationId: string) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: SendInput) =>
      api<ThreadMessage>(`/v1/conversations/${conversationId}/messages`, {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
      }),
    onSuccess: (message) => {
      queryClient.setQueryData<InfiniteData<MessageListResponse>>(
        inboxKeys.thread(workspaceId, conversationId),
        (data) => upsertThreadMessage(data, message),
      );
      void queryClient.invalidateQueries({
        queryKey: [...inboxKeys.conversations(workspaceId), 'list'],
      });
    },
    onError: (error) => {
      // The window closed before the page noticed: reload the header so the composer switches.
      if (error instanceof ApiError && error.code === 'CONVERSATION_WINDOW_CLOSED') {
        void queryClient.invalidateQueries({
          queryKey: [...inboxKeys.conversations(workspaceId), 'one', conversationId],
        });
      }
    },
  });
}

/** Approved WhatsApp templates the closed-window composer offers (M1-22). */
export function useTemplates(conversationId: string, enabled: boolean) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? '', 'templates', conversationId],
    queryFn: async () =>
      (await api<InboxTemplateListResponse>(`/v1/conversations/${conversationId}/templates`)).data,
    enabled: !!active && enabled,
    staleTime: 60_000,
  });
}

/** Sends a failed message again. */
export function useRetryMessage(conversationId: string) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  return useMutation({
    mutationFn: (messageId: string) =>
      api<ThreadMessage>(`/v1/conversations/${conversationId}/messages/${messageId}/retry`, {
        method: 'POST',
      }),
    onSuccess: (message) => {
      queryClient.setQueryData<InfiniteData<MessageListResponse>>(
        inboxKeys.thread(workspaceId, conversationId),
        (data) => upsertThreadMessage(data, message),
      );
    },
  });
}

/** Uploads a file for a reply: ask for a signed URL, PUT the bytes, then mark it complete. */
export async function uploadAttachment(file: File, signal?: AbortSignal): Promise<string> {
  const ticket = await api<UploadUrlResponse>('/v1/files/upload-url', {
    method: 'POST',
    body: {
      purpose: 'attachment',
      filename: file.name,
      mime: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    },
    signal,
  });
  let put: Response;
  try {
    put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      headers: ticket.headers,
      body: file,
      signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('NETWORK', 'The file could not be uploaded. Check your connection.', 0);
  }
  if (!put.ok)
    throw new ApiError('UPLOAD_FAILED', 'The file could not be uploaded. Try again.', put.status);
  await api<unknown>(`/v1/files/${ticket.fileId}/complete`, { method: 'POST', signal });
  return ticket.fileId;
}

// Notes (M1-21 slice 3). ---------------------------------------------------------------------

/** A conversation's private notes, oldest first. */
export function useNotes(conversationId: string) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: inboxKeys.notes(active?.id ?? '', conversationId),
    queryFn: () => api<NoteListResponse>(`/v1/conversations/${conversationId}/notes`),
    enabled: !!active,
    refetchOnWindowFocus: true,
  });
}

/** Adds a private note; it shows in the thread as soon as the server stored it. */
export function useCreateNote(conversationId: string) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  return useMutation({
    mutationFn: (body: CreateNoteRequest) =>
      api<Note>(`/v1/conversations/${conversationId}/notes`, { method: 'POST', body }),
    onSuccess: (note) => {
      queryClient.setQueryData<NoteListResponse>(
        inboxKeys.notes(workspaceId, conversationId),
        (data) =>
          data && !data.data.some((n) => n.id === note.id) ? { data: [...data.data, note] } : data,
      );
    },
  });
}

/**
 * Assign / unassign and resolve / reopen (M1-23). The answer is the updated header; the list,
 * the counts and the thread (its new system event) refetch.
 */
export function useOwnership(conversationId: string) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  const onSuccess = (item: ConversationListItem) => {
    queryClient.setQueryData(
      [...inboxKeys.conversations(workspaceId), 'one', conversationId],
      item,
    );
    void queryClient.invalidateQueries({ queryKey: inboxKeys.conversations(workspaceId) });
  };
  const assign = useMutation({
    mutationFn: (membershipId: string | null) =>
      api<ConversationListItem>(`/v1/conversations/${conversationId}/assign`, {
        method: 'POST',
        body: { membershipId },
      }),
    onSuccess,
  });
  const setStatus = useMutation({
    mutationFn: (status: 'open' | 'resolved') =>
      api<ConversationListItem>(`/v1/conversations/${conversationId}`, {
        method: 'PATCH',
        body: { status },
      }),
    onSuccess,
  });
  return { assign, setStatus };
}
