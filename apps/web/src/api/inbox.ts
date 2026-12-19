import type {
  AttachmentUrlResponse,
  ConversationCountsResponse,
  ConversationListItem,
  ConversationListResponse,
  ConversationView,
  MessageListResponse,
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
import { api } from './client';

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
