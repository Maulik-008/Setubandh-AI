import type {
  ConversationCountsResponse,
  ConversationListResponse,
  ConversationView,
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
